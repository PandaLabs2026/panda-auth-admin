using System.Text;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Antiforgery;
using PandaAuth.Shared;

namespace PandaAuth.Admin;

internal static class ApplicationAccessPage
{
    internal static IResult Login(string key, string? message = null) => Page("应用授权", $"""
        <p>{Encode(message ?? "请用已获委派的 PandaAuth 账号登录。")}</p>
        <a href="{Encode(ApplicationAccess.Root + "/login" + QueryString.Create("applicationKey", key))}">登录应用授权</a>
        """);

    internal static IResult Denied(AntiforgeryTokenSet formToken, string key) => Page("无法进入应用授权", $"""
        <p>请确认当前账号已获该应用的管理委派，且已绑定 TOTP 验证器。</p>
        {Logout(key, formToken)}
        """, 403);

    internal static IResult Message(string title, string message, int status = 200, string? back = null)
    {
        var link = back is null ? string.Empty : $"""<p><a href="{Encode(back)}">返回应用授权</a></p>""";
        return Page(title, $"<p>{Encode(message)}</p>{link}", status);
    }

    internal static IResult Workspace(ApplicationDelegationSession application, AntiforgeryTokenSet formToken,
        ApplicationDelegationAccount? account = null, string? message = null, string? actor = null)
    {
        var key = application.ApplicationKey;
        var body = new StringBuilder();
        if (Uri.TryCreate(application.AdminUrl, UriKind.Absolute, out var adminUrl) &&
            adminUrl.IsWellFormedOriginalString() && adminUrl.Scheme == Uri.UriSchemeHttps &&
            adminUrl.UserInfo.Length == 0 && adminUrl.Query.Length == 0 && adminUrl.Fragment.Length == 0)
            body.Append($"""<p><a href="{Encode(adminUrl.AbsoluteUri)}">返回应用 Admin</a></p>""");

        if (message is not null) body.Append($"<p role=\"status\">{Encode(message)}</p>");
        if (application.Status == "disabled")
        {
            body.Append("<p>应用已停用。可以查看权限，角色变更已暂停。</p>");
        }

        if (application.OrdinaryRoles is { } ordinaryRoles)
        {
            body.Append("<h2>普通角色</h2>");
            if (ordinaryRoles.Count == 0) body.Append("<p>尚未定义普通角色。</p>");
            foreach (var role in ordinaryRoles)
            {
                body.Append($"""<details><summary>{Encode(role.DisplayName)} <code>{Encode(role.RoleKey)}</code>{(role.ResourcesConfigured ? "" : " · 待配置 API 资源")}</summary>""");
                if (role.Description is not null) body.Append($"<p>{Encode(role.Description)}</p>");
                if (application.Status != "disabled") body.Append(DefinitionForm(key, formToken, role));
                body.Append("</details>");
            }
            if (application.Status != "disabled")
                body.Append("<details><summary>创建普通角色</summary>" + DefinitionForm(key, formToken) + "</details>");
        }

        body.Append($"""
            <h2>可授予的角色</h2>
            {RoleList(application.Roles)}
            <h2>查找账号</h2>
            <form method="post" action="{Action("account", key)}">
                {ProofField(formToken)}
                <label for="account">完整用户名或邮箱</label>
                <input id="account" name="account" required maxlength="256" autocomplete="off">
                <button type="submit">查找</button>
            </form>
            """);
        if (account is not null)
        {
            body.Append($"<h2>{Encode(account.UserName)}</h2>");
            if (!account.Eligible) body.Append("<p>此账号当前不可获得角色。</p>");
            foreach (var role in application.Roles)
            {
                var hasRole = account.RoleKeys.Contains(role.RoleKey, StringComparer.Ordinal);
                var canChange = application.Status != "disabled" && (hasRole || account.Eligible && account.Subject != actor);
                body.Append($"""<details><summary>{Encode(role.DisplayName)} · {(hasRole ? "已授予" : "未授予")}</summary>""");
                if (canChange) body.Append(RoleForm(key, account.Subject, role.RoleKey, !hasRole, formToken));
                else body.Append("<p>当前无法修改此项授予。</p>");
                body.Append("</details>");
            }
        }
        body.Append(Logout(key, formToken));
        return Page(application.DisplayName + " · 应用授权", body.ToString());
    }

    private static string RoleList(IReadOnlyList<ApplicationDelegationRole> roles) =>
        roles.Count == 0 ? "<p>当前没有可授予的角色。</p>" :
            "<ul>" + string.Concat(roles.Select(role => $"<li>{Encode(role.DisplayName)} <code>{Encode(role.RoleKey)}</code></li>")) + "</ul>";

    private static string DefinitionForm(string key, AntiforgeryTokenSet token, ApplicationDelegationRoleDefinition? role = null)
    {
        var roleKey = role is null
            ? """<label>角色标识 <input name="roleKey" required maxlength="63" pattern="[a-z][a-z0-9]*(?:-[a-z0-9]+)*"></label>"""
            : $"""<input type="hidden" name="roleKey" value="{Encode(role.RoleKey)}">""";
        return $"""
            <form method="post" action="{Action(role is null ? "create-role" : "edit-role", key)}">
                {ProofField(token)}
                {roleKey}
                <label>角色名称 <input name="displayName" required maxlength="100" value="{Encode(role?.DisplayName ?? "")}"></label>
                <label>角色说明 <input name="description" maxlength="300" value="{Encode(role?.Description ?? "")}"></label>
                {MfaFields}
                <button type="submit">{(role is null ? "创建角色草稿" : "保存角色信息")}</button>
            </form>
            """;
    }

    private const string MfaFields = """
        <label>当前密码 <input name="currentPassword" type="password" autocomplete="current-password" required maxlength="1024"></label>
        <label>验证码 <input name="totpCode" inputmode="numeric" autocomplete="one-time-code" required pattern="[0-9][0-9][0-9][0-9][0-9][0-9]" maxlength="6"></label>
        """;

    private static string RoleForm(string key, string subject, string roleKey, bool granted, AntiforgeryTokenSet token) => $"""
        <form method="post" action="{Action("grant", key)}">
            {ProofField(token)}
            <input type="hidden" name="subject" value="{Encode(subject)}">
            <input type="hidden" name="roleKey" value="{Encode(roleKey)}">
            <input type="hidden" name="granted" value="{(granted ? "true" : "false")}">
            {MfaFields}
            <button type="submit">{(granted ? "授予角色" : "撤销角色")}</button>
        </form>
        """;

    private static string Logout(string key, AntiforgeryTokenSet token) => $"""
        <form class="logout" method="post" action="{Action("logout", key)}">
            {ProofField(token)}
            <button type="submit">退出应用授权</button>
        </form>
        """;

    private static string ProofField(AntiforgeryTokenSet token) =>
        $"""<input type="hidden" name="{Encode(token.FormFieldName)}" value="{Encode(token.RequestToken!)}">""";

    private static string Action(string action, string key) =>
        Encode(ApplicationAccess.Root + "/" + action + QueryString.Create("applicationKey", key));

    private static string Encode(string text) => HtmlEncoder.Default.Encode(text);

    private static IResult Page(string title, string body, int status = 200) => Results.Content($$"""
        <!doctype html>
        <html lang="zh-CN">
        <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <title>{{Encode(title)}} · PandaAuth</title>
            <style>
                :root { color-scheme: light dark; font: 16px system-ui, sans-serif; }
                main { max-width: 42rem; margin: 3rem auto; padding: 0 1rem; }
                form { display: flex; flex-wrap: wrap; align-items: end; gap: .75rem; margin: 1rem 0; }
                form > label { display: grid; gap: .35rem; }
                button, input { font: inherit; padding: .45rem; }
                details { margin: .75rem 0; }
                .logout { border-top: 1px solid GrayText; padding-top: 1rem; }
            </style>
        </head>
        <body><main><header>PandaAuth</header><h1>{{Encode(title)}}</h1>{{body}}</main></body>
        </html>
        """, "text/html; charset=utf-8", statusCode: status);
}
