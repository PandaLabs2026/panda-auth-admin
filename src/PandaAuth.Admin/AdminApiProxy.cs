using System.Collections.Concurrent;
using System.Net;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using PandaAuth.Shared;
using static OpenIddict.Abstractions.OpenIddictConstants;

namespace PandaAuth.Admin;

/// <summary>
/// BFF → IDP Admin 数据 API 的代理：转发请求（Bearer AT + 原始客户端 IP 透传），
/// 上游 401 时用 refresh token 换新令牌（重写会话 Cookie）后重试一次。
/// </summary>
/// <remarks>
/// <para>AT 有效期仅 10 分钟而会话 2 小时——刷新不是边角，是常规路径。
/// OpenIddict 的 refresh token 是一次性的：换到的新 AT/RT **必须**随 SignInAsync 回写会话，
/// 否则下一次刷新或登出撤销都会拿着已作废的旧 RT 失败；并发 401 的刷新单飞见
/// <see cref="RefreshGate"/>（同一只 RT 只允许兑换一次，输家复用赢家的新 AT）。</para>
/// <para>X-Forwarded-For 透传：本 BFF 的 ForwardedHeaders 已把 Caddy 传入的真实客户端 IP
/// 还原到 Connection.RemoteIpAddress；再作为 XFF 转给 IDP（IDP 同样只信任回环代理），
/// 管理审计于是记录到真人 IP 而非 127.0.0.1。</para>
/// </remarks>
public sealed class AdminApiProxy(
    HttpClient httpClient,
    IAdminSessionRefresher sessionRefresher,
    AdminSessionLifecycle sessionLifecycle,
    IAdminSessionState persistentSessionState,
    IHttpContextAccessor httpContextAccessor,
    ILogger<AdminApiProxy> logger)
{
    /// <summary>Validate the underlying IDP credentials before exposing a local session profile.</summary>
    internal async Task<(IResult? Failure, JsonElement DisplayName)> ValidateSessionAsync(
        Uri issuer, string subject, CancellationToken cancellationToken)
    {
        var result = await ForwardAsync(new Uri(issuer, PandaAuthEndpoints.Userinfo).AbsoluteUri, HttpMethod.Get, cancellationToken: cancellationToken);
        if (result is UpstreamResult { StatusCode: StatusCodes.Status200OK } userinfo)
        {
            try
            {
                using var document = JsonDocument.Parse(userinfo.Body);
                var fields = document.RootElement.EnumerateObject().ToArray();
                var subjects = fields.Where(field => field.NameEquals("sub")).ToArray();
                if (subjects.Length == 1 && subjects[0].Value.ValueKind == JsonValueKind.String &&
                    string.Equals(subjects[0].Value.GetString(), subject, StringComparison.Ordinal))
                {
                    var names = fields.Where(field => field.NameEquals(PandaAuthClaims.DisplayName)).ToArray();
                    if (names.Length == 0) return (null, default);
                    if (names.Length == 1 && names[0].Value.ValueKind is JsonValueKind.String or JsonValueKind.Null)
                        return (null, names[0].Value.Clone());
                }
            }
            catch (Exception exception) when (exception is JsonException or InvalidOperationException)
            {
                // Malformed upstream UserInfo must not become a local account name.
            }
            return (Results.Problem(statusCode: StatusCodes.Status502BadGateway, title: "IDP 会话响应无效"), default);
        }
        if (result is IStatusCodeHttpResult { StatusCode: StatusCodes.Status401Unauthorized })
        {
            var context = httpContextAccessor.HttpContext
                ?? throw new InvalidOperationException("AdminApiProxy 只能在请求上下文内使用。");
            await context.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
        }
        return (result, default);
    }

    /// <summary>
    /// 按 subject 的刷新单飞闸门：串行信号量 + 最近一次成功刷新的输出。
    /// </summary>
    /// <remarks>
    /// <para>为什么必须单飞：AT 仅 10 分钟而会话 2 小时，前端常态并发（users 页的
    /// Promise.all 等）。两个并发 401 各自拿**同一只一次性 RT** 去刷新，输家吃 invalid_grant
    /// 被踢回登录，还可能触发 IDP 的重放检测把整条令牌链吊销。闸门按 subject 分桶：
    /// 不同管理员互不阻塞；条目数以管理员数为上界，进程生命周期内驻留（不回收）。</para>
    /// <para><see cref="LastRefresh"/> 是并发场景的第二通道：在途请求的 Cookie 在发送时已冻结，
    /// 输家重读会话票据看到的仍是旧 RT——只能从这里拿到赢家刚换出的新 AT。读写都在
    /// 信号量临界区内完成，无需额外同步。前提是 admin BFF 单实例部署（compose 现状），
    /// 多实例需要外移到共享存储才能维持同等保证。</para>
    /// </remarks>
    private sealed class RefreshGate
    {
        public SemaphoreSlim Semaphore { get; } = new(1, 1);

        public (string OldRefreshToken, string? NewAccessToken)? LastRefresh { get; set; }
    }

    private static readonly ConcurrentDictionary<string, RefreshGate> RefreshGates = new();

    public async Task<IResult> ForwardAsync(
        string pathWithQuery,
        HttpMethod method,
        string? jsonBody = null,
        CancellationToken cancellationToken = default,
        bool allowLegacyBareMfaChallenge = true,
        string? upstreamHost = null)
    {
        var context = httpContextAccessor.HttpContext
            ?? throw new InvalidOperationException("AdminApiProxy 只能在请求上下文内使用。");

        var session = await context.AuthenticateAsync(CookieAuthenticationDefaults.AuthenticationScheme);
        if (sessionLifecycle.IsRevoked(session.Principal ?? context.User, session.Properties))
        {
            return Results.Unauthorized();
        }
        if (!AdminSessionLifecycle.TryGetSessionId(session.Principal ?? context.User, out var sessionId)
            || await persistentSessionState.IsRevokedAsync(sessionId, cancellationToken))
        {
            return Results.Unauthorized();
        }

        var tokens = SessionTokens.Read(session);
        if (tokens.AccessToken is null)
        {
            // 会话里没有 AT（理论不该发生：登录回调都会 StoreTokens）——按未认证处理。
            return Results.Unauthorized();
        }

        try
        {
            using var first = await SendAsync(httpClient, pathWithQuery, method, jsonBody, tokens.AccessToken, context, upstreamHost, cancellationToken);
            if (first.StatusCode == HttpStatusCode.Unauthorized)
            {
                logger.LogInformation("Admin API 返回 401，尝试刷新令牌后重试（path={Path}）。", pathWithQuery);
                var refreshed = await TryRefreshAsync(context, tokens, cancellationToken);
                if (refreshed is null)
                {
                    // 刷新失败：会话中的令牌已彻底失效（被吊销/IDP 侧登出），让前端走重新登录。
                    return Results.Unauthorized();
                }

                using var second = await SendAsync(httpClient, pathWithQuery, method, jsonBody, refreshed, context, upstreamHost, cancellationToken);
                return await ToResultAsync(second, cancellationToken, allowLegacyBareMfaChallenge);
            }

            return await ToResultAsync(first, cancellationToken, allowLegacyBareMfaChallenge);
        }
        catch (Exception exception) when (exception is HttpRequestException or TaskCanceledException)
        {
            if (cancellationToken.IsCancellationRequested)
            {
                // 请求方取消（浏览器断开/前端 abort）：原样上抛，交给框架按取消记账——
                // 把「客户端不等了」与「上游故障」区分开，不折算 5xx 污染错误指标。
                throw;
            }

            // IDP 内部地址不可达（宕机/网络）：与上游错误区分开，运维一眼可辨。
            // HttpClient 30s 超时抛的同样是 TaskCanceledException 且不会置调用方 token——
            // 与请求方取消靠上面的 IsCancellationRequested 区分；此前只 catch
            // HttpRequestException，超时漏成裸 500。
            logger.LogError(exception, "Admin API 上游不可达（path={Path}）。", pathWithQuery);
            return Results.Problem(
                statusCode: StatusCodes.Status502BadGateway,
                title: "IDP 不可达",
                detail: "管理数据服务暂时不可用，请稍后重试。");
        }
    }

    private static async Task<HttpResponseMessage> SendAsync(
        HttpClient httpClient,
        string pathWithQuery,
        HttpMethod method,
        string? jsonBody,
        string accessToken,
        HttpContext context,
        string? upstreamHost,
        CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(method, pathWithQuery);
        request.Headers.Host = upstreamHost;
        request.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", accessToken);

        // 把 BFF 已还原的真实客户端 IP 转给 IDP（见类注释）。
        if (context.Connection.RemoteIpAddress is { } ip)
        {
            request.Headers.TryAddWithoutValidation("X-Forwarded-For", ip.ToString());
        }

        // 操作授权头透传（AUTH-DELIVERY-002）：浏览器侧授权对话框签发后，前端在重放
        // 受门禁请求时携带；代理层不解释内容，仅原样转给 IDP 消费。
        var grantHeader = context.Request.Headers["X-Panda-Mfa-Grant"].ToString();
        if (!string.IsNullOrWhiteSpace(grantHeader))
        {
            request.Headers.TryAddWithoutValidation("X-Panda-Mfa-Grant", grantHeader);
        }

        if (method == HttpMethod.Patch && context.Request.Headers.TryGetValue("If-Match", out var ifMatch))
            request.Headers.TryAddWithoutValidation("If-Match", ifMatch.ToArray());

        if (jsonBody is not null)
        {
            request.Content = new StringContent(jsonBody, Encoding.UTF8, "application/json");
        }

        return await httpClient.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
    }

    /// <summary>
    /// 刷新会话令牌：换新 AT/RT 并重写会话 Cookie，**保留既有已门禁的会话身份**。
    /// 失败（无 RT / IDP 拒绝）返回 null。
    /// </summary>
    /// <remarks>
    /// 单飞两层（见 <see cref="RefreshGate"/> 注释）：进入临界区后先重读会话票据——
    /// RT 已不同于本请求出发时那只，说明他人已刷新并回写 Cookie，直接复用新 AT 重试原请求；
    /// 在途请求的 Cookie 发送时已冻结、重读仍是旧 RT，则比对 <see cref="RefreshGate.LastRefresh"/>：
    /// 本请求持有的旧 RT 恰是上一位赢家刚兑换过的——同样直接复用，不发刷新。
    /// </remarks>
    private async Task<string?> TryRefreshAsync(
        HttpContext context,
        (string? AccessToken, string? RefreshToken) current,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrEmpty(current.RefreshToken))
        {
            // 会话票据没有 RT：多半是很早版本登录签发的旧会话。记 warning 而非静默——
            // 这是「数据请求 401 → 重登」链路里最隐蔽的一环。
            logger.LogWarning("会话票据中没有 refresh_token，无法刷新（旧版会话？重新登录即自愈）。");
            return null;
        }

        var subject = context.User.FindFirst(Claims.Subject)?.Value ?? string.Empty;
        var gate = RefreshGates.GetOrAdd(subject, static _ => new RefreshGate());

        // WaitAsync 留在 try 之外：取消发生在等锁期间时直接抛出，不得对未持有的信号量 Release。
        await gate.Semaphore.WaitAsync(cancellationToken);
        try
        {
            var session = await context.AuthenticateAsync(CookieAuthenticationDefaults.AuthenticationScheme);
            var latest = SessionTokens.Read(session);
            if (sessionLifecycle.IsRevoked(session.Principal ?? context.User, session.Properties))
            {
                return null;
            }
            if (!AdminSessionLifecycle.TryGetSessionId(session.Principal ?? context.User, out var sessionId)
                || await persistentSessionState.IsRevokedAsync(sessionId, cancellationToken))
            {
                return null;
            }

            // 层一（票据重读）：请求晚于他人刷新完成到达（浏览器已吃到新 Cookie）时，
            // 票据里已是新 RT——直接复用新 AT，连 IDP 都不必问。
            if (!string.Equals(latest.RefreshToken, current.RefreshToken, StringComparison.Ordinal)
                && latest.AccessToken is { } carried)
            {
                return carried;
            }

            // 层二（赢家结果复用）：并发在途请求的 Cookie 在发送时已冻结，重读票据看不到
            // 他人的回写——但同 subject 的上一位赢家刚兑换过这只 RT，其新 AT 可直接复用。
            // 没有这一层，排队的输家会拿已作废的旧 RT 再刷一次：invalid_grant 是最好结局，
            // 触发 IDP 重放检测则整条令牌链吊销（在线管理员全部被踢回登录）。
            if (gate.LastRefresh is { } outcome
                && string.Equals(outcome.OldRefreshToken, current.RefreshToken, StringComparison.Ordinal)
                && outcome.NewAccessToken is { } inherited)
            {
                return inherited;
            }

            return await RefreshAsync(context, current.RefreshToken, session, gate, cancellationToken);
        }
        finally
        {
            gate.Semaphore.Release();
        }
    }

    /// <summary>
    /// 实际执行刷新并回写会话（调用方必须已持有该 subject 的 <see cref="RefreshGate"/> 信号量，
    /// 且 <paramref name="refreshToken"/> 已在 TryRefreshAsync 入口验过非空）。
    /// </summary>
    private async Task<string?> RefreshAsync(
        HttpContext context,
        string refreshToken,
        AuthenticateResult session,
        RefreshGate gate,
        CancellationToken cancellationToken)
    {
        try
        {
            var result = await sessionRefresher.RefreshAsync(context, refreshToken, cancellationToken);
            if (sessionLifecycle.IsRevoked(context.User, session.Properties)
                || !AdminSessionLifecycle.TryGetSessionId(context.User, out var sessionId)
                || await persistentSessionState.IsRevokedAsync(sessionId, cancellationToken))
            {
                return null;
            }

            // 沿用既有会话身份、只更新令牌——刻意**不**用刷新 principal 重建身份：
            // 刷新流不经过 userinfo 并入，principal 不带 roles claim（IDP 把角色只写入 AT），
            // 若据此重建，角色门禁必然误杀并把在线管理员踢回登录——「进入子页面后
            // 跳回概览」一类问题的根因即在此。角色回收由令牌侧兜底：冻结/重置已联动
            // RevokeUserTokens，令牌失效即会话失效。
            var identity = new ClaimsIdentity(context.User.Identity!);

            // 回写必须继承原票据的持久化属性：IsPersistent/ExpiresUtc 若在此重置，
            // 「记住我」语义被悄悄改写，且每次刷新都把 2 小时滑动窗口整个续满——
            // 刷新是 10 分钟 AT 下的常态路径，等于会话永不过期。
            var properties = new AuthenticationProperties
            {
                IsPersistent = session.Properties?.IsPersistent ?? false,
                ExpiresUtc = session.Properties?.ExpiresUtc,
            };
            if (session.Properties?.Items.TryGetValue(SessionTokens.AdminResourceProperty, out var resource) == true)
                properties.Items[SessionTokens.AdminResourceProperty] = resource;
            var tokens = new List<AuthenticationToken>();
            if (result.AccessToken is { } accessToken)
            {
                tokens.Add(new AuthenticationToken { Name = SessionTokens.AccessTokenName, Value = accessToken });
            }

            if (result.RefreshToken is { } rotatedRefreshToken)
            {
                tokens.Add(new AuthenticationToken { Name = SessionTokens.RefreshTokenName, Value = rotatedRefreshToken });
            }

            if (tokens.Count > 0)
            {
                properties.StoreTokens(tokens);
            }

            await context.SignInAsync(CookieAuthenticationDefaults.AuthenticationScheme, new ClaimsPrincipal(identity), properties);

            // 记录本次兑换供并发输家复用（见 RefreshGate.LastRefresh 注释）。
            gate.LastRefresh = (refreshToken, result.AccessToken);
            return result.AccessToken;
        }
        catch (Exception exception)
        {
            // 刷新失败不外抛：代理层把它折算成未认证，前端跳登录。
            logger.LogWarning(exception, "会话令牌刷新失败（不影响请求方收到 401）。");
            return null;
        }
    }

    private static async Task<IResult> ToResultAsync(
        HttpResponseMessage response, CancellationToken cancellationToken, bool allowLegacyBareMfaChallenge)
    {
        var contentType = response.Content.Headers.ContentType?.ToString() ?? "application/json";
        var body = await response.Content.ReadAsStringAsync(cancellationToken);

        // 403 语义二分：上游 MFA 门禁（server 侧 Forbid）与真正的权限拒绝在状态码上不可分，
        // 前端把任意 403 当 step-up 会把权限拒绝误导向 /account/mfa。以响应体判定，命中才附加
        // X-Panda-Mfa-Required: true 供前端精确跳转；带明确 JSON 错误描述的 403 走普通错误展示。
        // 当前 Server 明确返回 mfaRequired；仍保留空体 403 的兼容分支，避免依赖升级同步。
        // 旧式裸 Forbid() 也可能被默认 Cookie 方案转换为 302，本分支不能修正这种重定向。
        var mfaRequired = response.StatusCode == HttpStatusCode.Forbidden && IsMfaGate(body, allowLegacyBareMfaChallenge);
        // 操作授权门禁（AUTH-DELIVERY-002）：403 且响应体带 mfaGrantRequired 真标记——
        // 与 amr step-up 的 mfaRequired 不同标记，前端弹页内 TOTP(+密码)授权对话框而非整页跳转。
        var grantRequired = response.StatusCode == HttpStatusCode.Forbidden && IsGrantGate(body);
        return new UpstreamResult((int)response.StatusCode, contentType, body, mfaRequired, grantRequired, response.Headers.ETag?.ToString());
    }

    /// <summary>上游 403 是否命中操作授权门禁：响应体带布尔真 mfaGrantRequired（只认真标记）。</summary>
    private static bool IsGrantGate(string body)
    {
        if (string.IsNullOrWhiteSpace(body)) return false;
        try
        {
            using var document = JsonDocument.Parse(body);
            return document.RootElement.ValueKind == JsonValueKind.Object
                && document.RootElement.TryGetProperty("mfaGrantRequired", out var value)
                && value.ValueKind == JsonValueKind.True;
        }
        catch (JsonException)
        {
            return false;
        }
    }

    /// <summary>上游 403 是否命中 MFA 门禁：响应体带布尔真标记，或为空体（裸 Forbid 过渡期）。</summary>
    /// <remarks>
    /// <para>标记契约：ProblemDetails 顶层或 extensions 下的 mfaRequired / mfa_required，
    /// 只认**布尔真**——字符串/数字不算，避免「字段存在即命中」的误判；camelCase 是 MVC
    /// 序列化惯例，snake_case 是协议层惯例，两者都认。</para>
    /// <para>空体（裸 Forbid）按命中处理：server 现状即此形态，MFA 门禁与权限拒绝在空体上
    /// 本就不可分，维持合并前的「403 → step-up」行为，代价是罕见的真·权限拒绝（角色被回收）
    /// 也会被引去 step-up——重认证后自然回到正确状态。带 JSON 错误体却无标记的 403 一定是
    /// 明确描述过的失败（未来的权限拒绝形态），如实展示。</para>
    /// </remarks>
    private static bool IsMfaGate(string body, bool allowLegacyBareMfaChallenge)
    {
        if (string.IsNullOrWhiteSpace(body))
        {
            return allowLegacyBareMfaChallenge;
        }

        try
        {
            using var document = JsonDocument.Parse(body);
            var root = document.RootElement;
            return root.ValueKind == JsonValueKind.Object
                && (IsTrue(root, "mfaRequired")
                    || IsTrue(root, "mfa_required")
                    || (root.TryGetProperty("extensions", out var extensions)
                        && extensions.ValueKind == JsonValueKind.Object
                        && (IsTrue(extensions, "mfaRequired") || IsTrue(extensions, "mfa_required"))));
        }
        catch (JsonException)
        {
            // 非 JSON 响应体（HTML 等）不是 server 门禁的形态，按无标记处理。
            return false;
        }

        static bool IsTrue(JsonElement element, string name)
            => element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.True;
    }

    /// <summary>上游透传结果：除可选的 MFA/授权标记响应头外不改动任何内容（Results.Content 不支持自定义头）。</summary>
    private sealed class UpstreamResult(
        int statusCode, string contentType, string body, bool mfaRequired, bool grantRequired, string? etag) : IResult, IStatusCodeHttpResult
    {
        public int? StatusCode => statusCode;
        public string Body { get; } = body;

        public async Task ExecuteAsync(HttpContext httpContext)
        {
            httpContext.Response.StatusCode = statusCode;
            httpContext.Response.ContentType = contentType;
            if (etag is not null)
            {
                httpContext.Response.Headers.ETag = etag;
                httpContext.Response.Headers.CacheControl = "no-store";
            }
            if (mfaRequired)
            {
                httpContext.Response.Headers["X-Panda-Mfa-Required"] = "true";
            }
            if (grantRequired)
            {
                httpContext.Response.Headers["X-Panda-Mfa-Grant-Required"] = "true";
            }

            await httpContext.Response.WriteAsync(Body, httpContext.RequestAborted);
        }
    }
}
