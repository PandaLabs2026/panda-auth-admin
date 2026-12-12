using System.Security.Claims;
using Microsoft.AspNetCore.Authentication.Cookies;
using OpenIddict.Abstractions;
using PandaAuth.Shared;
using static OpenIddict.Abstractions.OpenIddictConstants;

namespace PandaAuth.Admin;

/// <summary>
/// OIDC 回调结果 → 管理后台会话 Cookie 身份的构建（含 AdminRole 门禁判定）。
/// internal 而非端点内联：角色门禁是 0.2 的安全核心，必须可单元测试
/// （先例：server 的 <c>AuthorizationController.CreatePrincipalAsync</c> 同为 internal 可测）。
/// </summary>
internal static class AdminSessionIdentity
{
    /// <summary>
    /// 从 OIDC 客户端认证结果的 Principal 构建会话身份，并判定是否具备 admin 角色。
    /// </summary>
    /// <param name="principal">回调 <c>AuthenticateAsync(OpenIddictClient)</c> 的 Principal（ID token + userinfo 合并结果）。</param>
    /// <returns>Cookie 身份与门禁判定；门禁不通过时身份仍返回（供审计日志记 sub），调用方不得 SignIn。</returns>
    public static (ClaimsIdentity Identity, bool IsAdmin) Build(ClaimsPrincipal principal)
    {
        // ASP.NET must use the OIDC role claim for Cookie role checks.
        var identity = new ClaimsIdentity(
            CookieAuthenticationDefaults.AuthenticationScheme, ClaimTypes.Name, Claims.Role);

        identity.AddClaim(new Claim(Claims.Subject, principal.GetClaim(Claims.Subject) ?? string.Empty));

        AddIfPresent(identity, principal, Claims.Email);
        AddIfPresent(identity, principal, PandaAuthClaims.TenantId);
        AddIfPresent(identity, principal, PandaAuthClaims.TenantHost);
        AddIfPresent(identity, principal, PandaAuthClaims.SsoSessionId);

        // 角色全量复制（不止 admin 一个）：会话端点回显 roles，管理侧功能将来按角色细分。
        // 门禁判定只认 PandaAuthRoles.Admin（share 契约常量，与 server 的 AdminRole 值一致）。
        var roles = principal.FindAll(Claims.Role).ToList();
        identity.AddClaims(roles);

        return (identity, roles.Any(role => string.Equals(role.Value, PandaAuthRoles.Admin, StringComparison.Ordinal)));
    }

    internal static bool IsDesignatedPlatformSubject(Uri issuer, string host, string subject, string? configuredSubject)
        => issuer.AbsoluteUri == CloudConfigScopes.Issuer
            && string.Equals(host, issuer.Host, StringComparison.OrdinalIgnoreCase)
            && !string.IsNullOrWhiteSpace(configuredSubject)
            && string.Equals(subject, configuredSubject, StringComparison.Ordinal);

    private static void AddIfPresent(ClaimsIdentity target, ClaimsPrincipal source, string claimType)
    {
        var value = source.GetClaim(claimType);
        if (!string.IsNullOrEmpty(value))
        {
            target.AddClaim(new Claim(claimType, value));
        }
    }
}
