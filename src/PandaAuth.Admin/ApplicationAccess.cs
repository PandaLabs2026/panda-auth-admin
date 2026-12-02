using System.Net;
using System.Net.Http.Headers;
using System.Security.Claims;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.Extensions.Caching.Memory;
using OpenIddict.Client;
using OpenIddict.Client.AspNetCore;
using PandaAuth.Shared;
using static OpenIddict.Abstractions.OpenIddictConstants;

namespace PandaAuth.Admin;

internal static partial class ApplicationAccess
{
    public const string Root = "/" + PandaAuthApplicationDelegationApi.BrowserArea;
    internal const string CookieScheme = "PandaAuth.ApplicationAccess";
    internal const string HttpClientName = "ApplicationAccess";
    private const string Provider = "pandaauth-application-access";
    private const string LoginCallback = Root + "/callback/login/pandaauth";
    private const string LogoutCallback = Root + "/callback/logout/pandaauth";
    private const string ApplicationKeyProperty = "application-access-key";
    private const string GrantRequiredHeader = "X-Panda-Mfa-Grant-Required";
    private const string GrantHeader = "X-Panda-Mfa-Grant";

    public static OpenIddictClientRegistration? Configure(WebApplicationBuilder builder, Uri issuer, string internalAddress)
    {
        if (!builder.Configuration.GetValue<bool>("Auth:ApplicationAccess:Enabled")) return null;
        var secret = builder.Configuration["Auth:ApplicationAccess:ClientSecret"];
        if (string.IsNullOrWhiteSpace(secret))
            throw new InvalidOperationException("Auth:ApplicationAccess:ClientSecret is required when application access is enabled.");

        builder.Services.AddMemoryCache();
        builder.Services.AddSingleton<ApplicationAccessTicketStore>();
        builder.Services.AddAuthentication().AddCookie(CookieScheme, options =>
        {
            options.Cookie.Name = CookieScheme;
            options.Cookie.Path = Root;
            options.Cookie.HttpOnly = true;
            options.Cookie.SecurePolicy = CookieSecurePolicy.Always;
            options.Cookie.SameSite = SameSiteMode.Lax;
            options.ExpireTimeSpan = TimeSpan.FromMinutes(10);
            options.SlidingExpiration = false;
        });
        builder.Services.AddOptions<CookieAuthenticationOptions>(CookieScheme)
            .Configure<ApplicationAccessTicketStore>((options, store) => options.SessionStore = store);
        var upstream = new Uri(internalAddress);
        // Exact account lookup sends a username or email in the upstream URI.
        builder.Services.AddHttpClient(HttpClientName, client =>
        {
            client.BaseAddress = upstream;
            client.Timeout = TimeSpan.FromSeconds(15);
        }).RemoveAllLoggers().ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler
        {
            AllowAutoRedirect = false,
            UseCookies = false,
        });

        return new OpenIddictClientRegistration
        {
            ProviderName = Provider,
            Issuer = issuer,
            ClientId = PandaAuthApplicationDelegationApi.ClientId,
            ClientSecret = secret,
            Scopes = { Scopes.OpenId, PandaAuthApplicationDelegationApi.Scope },
            RedirectUri = new Uri(LoginCallback.TrimStart('/'), UriKind.Relative),
            PostLogoutRedirectUri = new Uri(LogoutCallback.TrimStart('/'), UriKind.Relative),
        };
    }

    public static void Map(WebApplication app, bool enabled)
    {
        app.MapFallback(Root + "/{**path}", () => Results.NotFound()).AllowAnonymous();
        if (!enabled) return;

        var routes = app.MapGroup(Root).AllowAnonymous();
        routes.MapGet("/", (HttpContext context, string? applicationKey) =>
            RenderAsync(context, applicationKey, null));
        routes.MapGet("/login", (string? applicationKey) =>
        {
            if (!IsKey(applicationKey)) return Results.BadRequest();
            return Results.Challenge(new AuthenticationProperties
            {
                Items =
                {
                    [OpenIddictClientAspNetCoreConstants.Properties.ProviderName] = Provider,
                    [ApplicationKeyProperty] = applicationKey,
                },
                RedirectUri = PageUrl(applicationKey!),
            }, [OpenIddictClientAspNetCoreDefaults.AuthenticationScheme]);
        }).RequireRateLimiting("admin-login");
        app.MapGet(LoginCallback, CompleteLoginAsync).AllowAnonymous();
        app.MapGet(LogoutCallback, () => Results.Redirect(Root + "/")).AllowAnonymous();
        routes.MapPost("/{action}", (HttpContext context, string action, string? applicationKey) =>
            RenderAsync(context, applicationKey, action)).WithMetadata(new RequestSizeLimitAttribute(16384));
    }

    private static async Task<IResult> CompleteLoginAsync(HttpContext context, IConfiguration configuration)
    {
        var result = await context.AuthenticateAsync(OpenIddictClientAspNetCoreDefaults.AuthenticationScheme);
        var applicationKey = result.Properties?.GetString(ApplicationKeyProperty);
        var accessToken = result.Properties?.GetTokenValue("backchannel_access_token");
        var subject = result.Principal?.FindFirstValue(Claims.Subject);
        if (!result.Succeeded || result.Principal is null || !IsKey(applicationKey) ||
            string.IsNullOrEmpty(subject) || string.IsNullOrEmpty(accessToken) ||
            !TenantHostContext.TryValidate(context, result.Principal, out _,
                configuration.GetValue<bool>("Auth:TenantRouting:Enabled")))
        {
            return ApplicationAccessPage.Message("登录失败", "请从应用管理入口重新开始登录。", 403);
        }

        // Avoid reusing a live ticket reference when a callback is replayed or a second login
        // finishes in the same browser. Switching accounts requires ending this local session first.
        var current = await context.AuthenticateAsync(CookieScheme);
        if (current.Succeeded)
            return Results.Redirect(PageUrl(applicationKey!));

        var identity = new ClaimsIdentity(result.Principal.FindAll(PandaAuthClaims.TenantId)
            .Concat(result.Principal.FindAll(PandaAuthClaims.TenantHost))
            .Append(new Claim(ClaimTypes.NameIdentifier, subject)), CookieScheme);
        var properties = new AuthenticationProperties();
        properties.StoreTokens([new AuthenticationToken { Name = SessionTokens.AccessTokenName, Value = accessToken }]);
        await context.SignInAsync(CookieScheme, new ClaimsPrincipal(identity), properties);
        return Results.Redirect(PageUrl(applicationKey!));
    }

    private static async Task<IResult> RenderAsync(HttpContext context, string? applicationKey, string? action)
    {
        if (action is not (null or "account" or "grant" or "create-role" or "edit-role" or "logout")) return Results.NotFound();
        if (action is not "logout" && !IsKey(applicationKey))
            return action is null
                ? ApplicationAccessPage.Message("应用授权", "请从应用的 Admin 入口打开授权链接。")
                : Results.BadRequest();

        // Anonymous access here is limited to the landing page. Each operation explicitly authenticates
        // the dedicated cookie and then checks current delegation at the API.
        var session = await context.AuthenticateAsync(CookieScheme);
        var accessToken = session.Properties?.GetTokenValue(SessionTokens.AccessTokenName);
        if (session.Principal is null || string.IsNullOrEmpty(accessToken))
            return action is null ? ApplicationAccessPage.Login(applicationKey!) : Results.Unauthorized();
        context.User = session.Principal;

        var configuration = context.RequestServices.GetRequiredService<IConfiguration>();
        if (!TenantHostContext.TryValidate(context, session.Principal, out _,
                configuration.GetValue<bool>("Auth:TenantRouting:Enabled")))
            return Results.StatusCode(403);

        try
        {
            return await RenderAuthenticatedAsync(context, applicationKey, action, accessToken);
        }
        catch (Exception exception) when ((exception is HttpRequestException or OperationCanceledException or JsonException)
            && !context.RequestAborted.IsCancellationRequested)
        {
            return ApplicationAccessPage.Message("应用授权", "授权服务暂不可用，请稍后重试。", 503);
        }
    }

    private static async Task<IResult> RenderAuthenticatedAsync(
        HttpContext context, string? applicationKey, string? action, string accessToken)
    {
        var antiforgery = context.RequestServices.GetRequiredService<IAntiforgery>();
        if (action is not null)
        {
            // The form carries short strings only. Avoid multipart uploads on this browser channel.
            if (!context.Request.HasFormContentType ||
                !context.Request.ContentType!.StartsWith("application/x-www-form-urlencoded", StringComparison.OrdinalIgnoreCase))
                return Results.BadRequest();
            try
            {
                await antiforgery.ValidateRequestAsync(context);
            }
            catch (AntiforgeryValidationException)
            {
                return Results.BadRequest();
            }
        }
        if (action is "logout")
        {
            await context.SignOutAsync(CookieScheme);
            return Results.Redirect(IsKey(applicationKey) ? PageUrl(applicationKey!) : Root + "/");
        }

        var ct = context.RequestAborted;
        var client = context.RequestServices.GetRequiredService<IHttpClientFactory>().CreateClient(HttpClientName);
        var appQuery = QueryString.Create("applicationKey", applicationKey!);
        using var response = await SendAsync(client, context, accessToken, HttpMethod.Get,
            PandaAuthApplicationDelegationApi.Session + appQuery);
        if (response.StatusCode == HttpStatusCode.Unauthorized)
        {
            await context.SignOutAsync(CookieScheme);
            return ApplicationAccessPage.Login(applicationKey!, "授权会话已过期，请重新登录。");
        }

        var formToken = antiforgery.GetAndStoreTokens(context);
        if (response.StatusCode == HttpStatusCode.Forbidden)
            return ApplicationAccessPage.Denied(formToken, applicationKey!);
        if (!response.IsSuccessStatusCode) return OperationFailed(response.StatusCode, applicationKey!);

        var application = await response.Content.ReadFromJsonAsync<ApplicationDelegationSession>(ct);
        if (application is null || application.ApplicationKey != applicationKey)
            return OperationFailed(HttpStatusCode.BadGateway, applicationKey!);
        if (action is null) return ApplicationAccessPage.Workspace(application, formToken);

        var form = await context.Request.ReadFormAsync(ct);
        if (action == "account")
        {
            if (form["account"].ToString().Trim() is not { Length: > 0 and <= 256 } search || search.Any(char.IsControl))
                return Results.BadRequest();
            using var accountResponse = await SendAsync(client, context, accessToken, HttpMethod.Get,
                PandaAuthApplicationDelegationApi.Account + appQuery.Add("query", search));
            if (accountResponse.StatusCode == HttpStatusCode.NotFound)
                return ApplicationAccessPage.Workspace(application, formToken, message: "未找到匹配的账号。");
            if (!accountResponse.IsSuccessStatusCode) return OperationFailed(accountResponse.StatusCode, applicationKey!);

            var account = await accountResponse.Content.ReadFromJsonAsync<ApplicationDelegationAccount>(ct);
            return ApplicationAccessPage.Workspace(application, formToken, account,
                actor: context.User.FindFirstValue(ClaimTypes.NameIdentifier));
        }

        var totpCode = form["totpCode"].ToString();
        var password = form["currentPassword"].ToString();
        if (totpCode.Length != 6 || !totpCode.All(char.IsAsciiDigit) || password.Length is < 1 or > 1024)
            return Results.BadRequest();

        var roleKey = form["roleKey"].ToString();
        if (action is "create-role" or "edit-role")
        {
            var create = action == "create-role";
            var name = form["displayName"].ToString().Trim();
            var description = form["description"].ToString().Trim();
            if (!IsKey(roleKey) || name.Length is < 1 or > 100 || name.Any(char.IsControl)
                || description.Length > 300 || description.Any(char.IsControl)
                || application.OrdinaryRoles is null || application.Status == "disabled"
                || (!create && !application.OrdinaryRoles.Any(role => role.RoleKey == roleKey)))
                return Results.BadRequest();

            var note = description.Length == 0 ? null : description;
            var definition = new ApplicationDelegationRoleDefinitionRequest(applicationKey, roleKey, name, note);
            var definitionAction = new ProtectedAction(create ? HttpMethod.Post : HttpMethod.Patch,
                PandaAuthApplicationDelegationApi.RoleDefinitions, definition,
                create ? PandaAuthApplicationDelegationApi.CreateRoleOperation : PandaAuthApplicationDelegationApi.EditRoleOperation,
                new() { ["roleKey"] = roleKey, ["displayName"] = name, ["description"] = note },
                create ? HttpStatusCode.Created : HttpStatusCode.NoContent);
            return await ApplyWithProofAsync(client, context, accessToken, application.ApplicationKey,
                definitionAction, totpCode, password) ?? Results.Redirect(PageUrl(application.ApplicationKey));
        }

        var subject = form["subject"].ToString();
        var granted = form["granted"].ToString();
        if (subject.Length is < 1 or > 450 || subject.Any(char.IsControl)
            || !application.Roles.Any(role => role.RoleKey == roleKey) || granted is not ("true" or "false"))
            return Results.BadRequest();

        var change = new AdminSetApplicationRoleGrantRequest(applicationKey, subject, roleKey, granted == "true");
        var grantAction = new ProtectedAction(HttpMethod.Put, PandaAuthApplicationDelegationApi.RoleGrants, change,
            PandaAuthApplicationDelegationApi.RoleGrantOperation,
            new() { ["subject"] = subject, ["roleKey"] = roleKey, ["granted"] = granted }, HttpStatusCode.NoContent);
        return await ApplyWithProofAsync(client, context, accessToken, application.ApplicationKey, grantAction, totpCode, password)
            ?? ApplicationAccessPage.Workspace(application, formToken, message: granted == "true" ? "角色已授予。" : "角色已撤销。");
    }

    private static async Task<IResult?> ApplyWithProofAsync(HttpClient client, HttpContext context, string accessToken,
        string applicationKey, ProtectedAction action, string totpCode, string password)
    {
        var ct = context.RequestAborted;
        using var challenge = await SendAsync(client, context, accessToken, action.Method, action.Route, action.Body);
        if (challenge.StatusCode != HttpStatusCode.Forbidden ||
            !challenge.Headers.TryGetValues(GrantRequiredHeader, out var values) || !values.Contains("true"))
            return OperationFailed(challenge.StatusCode, applicationKey!);

        var proof = await challenge.Content.ReadFromJsonAsync<GrantChallenge>(ct);
        if (proof is null || proof.Operation != action.Operation || proof.TargetId != applicationKey
            || proof.Parameters is not { } parameters || parameters.Count != action.Parameters.Count
            || action.Parameters.Any(item => !parameters.TryGetValue(item.Key, out var value) || value != item.Value))
            return OperationFailed(HttpStatusCode.BadGateway, applicationKey!);

        using var issued = await SendAsync(client, context, accessToken, HttpMethod.Post,
            PandaAuthApplicationDelegationApi.MfaGrants,
            new { proof.Operation, proof.TargetId, proof.Parameters, TotpCode = totpCode, CurrentPassword = password });
        if (!issued.IsSuccessStatusCode) return OperationFailed(issued.StatusCode, applicationKey!);
        var grant = await issued.Content.ReadFromJsonAsync<GrantIssued>(ct);
        if (grant is null || grant.GrantId == Guid.Empty)
            return OperationFailed(HttpStatusCode.BadGateway, applicationKey!);

        using var updated = await SendAsync(client, context, accessToken, action.Method, action.Route, action.Body, grant.GrantId);
        return updated.StatusCode == action.Success ? null : OperationFailed(updated.StatusCode, applicationKey);
    }

    private static async Task<HttpResponseMessage> SendAsync(HttpClient client, HttpContext context, string accessToken,
        HttpMethod method, string route, object? body = null, Guid? grant = null)
    {
        using var request = new HttpRequestMessage(method, route);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
        if (context.Connection.RemoteIpAddress is { } ip)
            request.Headers.TryAddWithoutValidation("X-Forwarded-For", ip.ToString());
        if (body is not null) request.Content = JsonContent.Create(body);
        if (grant is { } id) request.Headers.Add(GrantHeader, id.ToString());
        return await client.SendAsync(request, context.RequestAborted);
    }

    private static IResult OperationFailed(HttpStatusCode status, string applicationKey)
    {
        var (message, code) = status switch
        {
            HttpStatusCode.Unauthorized => ("授权会话已过期，请重新登录。", 401),
            HttpStatusCode.BadRequest => ("请求或身份验证有误，请重新查询账号后重试。", 400),
            HttpStatusCode.Forbidden => ("当前账号没有权限完成此操作。", 403),
            HttpStatusCode.Conflict => ("应用授权已更新，请重新查询账号后重试。", 409),
            HttpStatusCode.TooManyRequests => ("请求过于频繁，请稍后重试。", 429),
            _ => ("授权服务暂不可用，请稍后重试。", 503),
        };
        return ApplicationAccessPage.Message("应用授权", message, code, PageUrl(applicationKey));
    }

    internal static string PageUrl(string key) => Root + "/" + QueryString.Create("applicationKey", key);

    private static bool IsKey(string? key) => key is { Length: > 0 and <= 63 } && ValidKey().IsMatch(key);

    [GeneratedRegex(@"\A[a-z][a-z0-9]*(?:-[a-z0-9]+)*\z", RegexOptions.CultureInvariant)]
    private static partial Regex ValidKey();

    private sealed record ProtectedAction(HttpMethod Method, string Route, object Body, string Operation,
        Dictionary<string, string?> Parameters, HttpStatusCode Success);

    private sealed record GrantChallenge(string Operation, string TargetId, Dictionary<string, string?> Parameters);
    private sealed record GrantIssued(Guid GrantId);
}

internal sealed class ApplicationAccessTicketStore(IMemoryCache cache) : ITicketStore
{
    public Task<string> StoreAsync(AuthenticationTicket ticket)
    {
        var key = "application-access:" + Guid.NewGuid().ToString("N");
        cache.Set(key, ticket, ticket.Properties.ExpiresUtc!.Value);
        return Task.FromResult(key);
    }

    public Task RenewAsync(string key, AuthenticationTicket ticket)
    {
        cache.Set(key, ticket, ticket.Properties.ExpiresUtc!.Value);
        return Task.CompletedTask;
    }

    public Task<AuthenticationTicket?> RetrieveAsync(string key) =>
        Task.FromResult(cache.TryGetValue<AuthenticationTicket>(key, out var ticket) ? ticket : null);

    public Task RemoveAsync(string key)
    {
        cache.Remove(key);
        return Task.CompletedTask;
    }
}
