namespace PandaAuth.Admin;

/// <summary>管理后台安全响应头（CSP 允许内联样式与 vite 产物）。</summary>
public sealed class SecurityHeadersMiddleware(RequestDelegate next)
{
    public async Task InvokeAsync(HttpContext context)
    {
        var headers = context.Response.Headers;
        headers.XContentTypeOptions = "nosniff";
        headers.XFrameOptions = "DENY";
        headers["Referrer-Policy"] = "no-referrer";
        headers["Content-Security-Policy"] = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; script-src 'self'";
        headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()";
        if (context.Request.IsHttps) headers.StrictTransportSecurity = "max-age=31536000";
        if (context.Request.Path.StartsWithSegments("/admin/api")
            || context.Request.Path.StartsWithSegments("/admin/callback")
            || context.Request.Path.StartsWithSegments(ApplicationAccess.Root))
            headers.CacheControl = "no-store";

        await next(context);
    }
}
