using System.Net;
using System.Net.Http.Json;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Http;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Protocols;
using OpenIddict.Abstractions;
using OpenIddict.Client;
using PandaAuth.Shared;
using Xunit;
using static OpenIddict.Abstractions.OpenIddictConstants;

namespace PandaAuth.Admin.Tests;

public class ApplicationAccessTests
{
    [Fact]
    public async Task DisabledPrefixStopsBeforeTheSystemAdminChallenge()
    {
        using var factory = new AccessFactory(enabled: false);
        using var client = CreateClient(factory);
        using var response = await client.GetAsync("/app-access/?applicationKey=reports");

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task DedicatedAndSystemChallengesUseDifferentClientsAndCallbacks()
    {
        using var factory = new AccessFactory(enabled: true);
        using var client = CreateClient(factory);
        using var page = await client.GetAsync("/app-access/?applicationKey=reports");
        Assert.Equal(HttpStatusCode.OK, page.StatusCode);
        Assert.Contains("no-store", page.Headers.CacheControl!.ToString());
        Assert.Contains("/app-access/login?applicationKey=reports", await page.Content.ReadAsStringAsync());

        using var delegated = await client.GetAsync("/app-access/login?applicationKey=reports");
        using var admin = await client.GetAsync("/admin/challenge");
        var delegatedQuery = ChallengeQuery(delegated);
        var adminQuery = ChallengeQuery(admin);

        Assert.Equal(PandaAuthApplicationDelegationApi.ClientId, delegatedQuery["client_id"]);
        Assert.Equal("https://localhost/app-access/callback/login/pandaauth", delegatedQuery["redirect_uri"]);
        Assert.Equal("S256", delegatedQuery["code_challenge_method"]);
        var scopes = delegatedQuery["scope"].ToString().Split(' ');
        Assert.Contains(PandaAuthApplicationDelegationApi.Scope, scopes);
        Assert.DoesNotContain(PandaAuthAdminApi.Scope, scopes);
        Assert.DoesNotContain(Scopes.OfflineAccess, scopes);
        Assert.Equal("admin-web", adminQuery["client_id"]);
        Assert.Contains(PandaAuthAdminApi.Scope, adminQuery["scope"].ToString().Split(' '));
        Assert.Equal("https://localhost/admin/callback/login/pandaauth", adminQuery["redirect_uri"]);
    }

    [Theory]
    [InlineData("https://example.test")]
    [InlineData("../admin")]
    [InlineData("Reports")]
    [InlineData("a--b")]
    public async Task InvalidApplicationKeysCannotStartLogin(string key)
    {
        using var factory = new AccessFactory(enabled: true);
        using var client = CreateClient(factory);
        using var response = await client.GetAsync(QueryHelpers.AddQueryString("/app-access/login", "applicationKey", key));
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task BrowserSessionUsesOnlyDelegatedBearerAndAuthorizesTheExactForm()
    {
        using var factory = new AccessFactory(enabled: true);
        using var client = CreateClient(factory);
        var fixture = factory.Fixture;

        using var challenge = await client.GetAsync("/app-access/login?applicationKey=reports");
        var query = ChallengeQuery(challenge);
        fixture.Nonce = query["nonce"].ToString();
        var callback = QueryHelpers.AddQueryString("/app-access/callback/login/pandaauth", new Dictionary<string, string?>
        {
            ["code"] = "fixture-code",
            ["state"] = query["state"].ToString(),
        });
        using var loggedIn = await client.GetAsync(callback);
        Assert.Equal(HttpStatusCode.Redirect, loggedIn.StatusCode);
        Assert.Equal("/app-access/?applicationKey=reports", loggedIn.Headers.Location?.ToString());
        var cookie = Assert.Single(loggedIn.Headers.GetValues("Set-Cookie"),
            header => header.StartsWith("PandaAuth.ApplicationAccess=", StringComparison.Ordinal));
        Assert.Contains("path=/app-access", cookie, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("httponly", cookie, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("secure", cookie, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain(AccessFixture.Bearer, cookie);
        Assert.DoesNotContain(loggedIn.Headers.GetValues("Set-Cookie"), header => header.StartsWith("PandaAuth.Admin="));

        // Even an explicit replay of the delegated cookie to system Admin cannot authenticate there.
        using var admin = new HttpRequestMessage(HttpMethod.Get, "/admin/api/session");
        admin.Headers.Add("Cookie", cookie.Split(';')[0]);
        using var system = await client.SendAsync(admin);
        Assert.Equal(HttpStatusCode.Unauthorized, system.StatusCode);

        using var page = await client.GetAsync("/app-access/?applicationKey=reports");
        var html = await page.Content.ReadAsStringAsync();
        Assert.Equal(HttpStatusCode.OK, page.StatusCode);
        Assert.Contains("https://reports.example.test/admin", html);
        Assert.DoesNotContain("<script>", html);
        var csrf = Regex.Match(html, """name="__RequestVerificationToken" value="([^"]+)" """.TrimEnd()).Groups[1].Value;
        Assert.NotEmpty(csrf);
        Assert.Contains("/app-access/create-role?applicationKey=reports", html);
        var roleDefinition = new Dictionary<string, string>
        {
            ["__RequestVerificationToken"] = csrf, ["roleKey"] = "reviewer", ["displayName"] = " Reviewer ",
            ["description"] = " Reviews reports ", ["totpCode"] = "012345", ["currentPassword"] = "fixture-password",
        };
        using var created = await SubmitAsync(client, "create-role", roleDefinition);
        Assert.Equal(HttpStatusCode.Redirect, created.StatusCode);
        using var rolePage = await client.GetAsync(created.Headers.Location);
        Assert.Contains("Reviews reports", await rolePage.Content.ReadAsStringAsync());
        roleDefinition["displayName"] = "Report reviewer";
        roleDefinition["description"] = "";
        using var edited = await SubmitAsync(client, "edit-role", roleDefinition);
        Assert.Equal(HttpStatusCode.Redirect, edited.StatusCode);
        Assert.Equal("Report reviewer", fixture.Definition?.DisplayName);
        Assert.Null(fixture.Definition?.Description);
        roleDefinition["roleKey"] = "owner";
        using var protectedEdit = await SubmitAsync(client, "edit-role", roleDefinition);
        Assert.Equal(HttpStatusCode.BadRequest, protectedEdit.StatusCode);
        Assert.Equal(2, fixture.DefinitionWrites);
        using var noProof = await SubmitAsync(client, "account", new() { ["account"] = "a+b@example.test" });
        Assert.Equal(HttpStatusCode.BadRequest, noProof.StatusCode);
        Assert.Equal(0, fixture.AccountRequests);

        using var lookup = await SubmitAsync(client, "account", new()
        {
            ["account"] = "a+b@example.test", ["__RequestVerificationToken"] = csrf,
        });
        Assert.Equal(HttpStatusCode.OK, lookup.StatusCode);
        var account = await lookup.Content.ReadAsStringAsync();
        Assert.Contains("""name="subject" value="fixture-user" """.TrimEnd(), account);
        Assert.Contains("""name="roleKey" value="viewer" """.TrimEnd(), account);

        using var forgedRole = await SubmitAsync(client, "grant", Change(csrf, "protected"));
        Assert.Equal(HttpStatusCode.BadRequest, forgedRole.StatusCode);
        Assert.Empty(fixture.GrantSteps);
        using var updated = await SubmitAsync(client, "grant", Change(csrf, "viewer"));
        Assert.Equal(HttpStatusCode.OK, updated.StatusCode);
        Assert.Equal(new[] { "challenge", "issue", "consume" }, fixture.GrantSteps);
        Assert.DoesNotContain("fixture-password", await updated.Content.ReadAsStringAsync());

        using var otherApp = await client.GetAsync("/app-access/?applicationKey=other");
        Assert.Equal(HttpStatusCode.Forbidden, otherApp.StatusCode);
        fixture.Revoked = true;
        using var revoked = await SubmitAsync(client, "grant", Change(csrf, "viewer"));
        Assert.Equal(HttpStatusCode.Forbidden, revoked.StatusCode);
        Assert.Equal(3, fixture.GrantSteps.Count);

        using var logout = await SubmitAsync(client, "logout", new() { ["__RequestVerificationToken"] = csrf });
        Assert.Equal(HttpStatusCode.Redirect, logout.StatusCode);
        fixture.Revoked = false;
        using var replay = new HttpRequestMessage(HttpMethod.Get, "/app-access/?applicationKey=reports");
        replay.Headers.Add("Cookie", cookie.Split(';')[0]);
        using var afterLogout = await client.SendAsync(replay);
        Assert.DoesNotContain("https://reports.example.test/admin", await afterLogout.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task DedicatedLoginStateIsRejectedByTheSystemCallback()
    {
        using var factory = new AccessFactory(enabled: true);
        using var client = CreateClient(factory);
        using var challenge = await client.GetAsync("/app-access/login?applicationKey=reports");
        var query = ChallengeQuery(challenge);
        var url = QueryHelpers.AddQueryString("/admin/callback/login/pandaauth", new Dictionary<string, string?>
        {
            ["code"] = "fixture-code",
            ["state"] = query["state"].ToString(),
        });
        using var response = await client.GetAsync(url);

        Assert.Equal(0, factory.Fixture.TokenRequests);
        Assert.DoesNotContain(response.Headers.TryGetValues("Set-Cookie", out var cookies) ? cookies : [],
            cookie => cookie.StartsWith("PandaAuth.Admin=") || cookie.StartsWith("PandaAuth.ApplicationAccess="));
    }

    [Fact]
    public async Task AnonymousWriteNeverAcceptsBrowserBearer()
    {
        using var factory = new AccessFactory(enabled: true);
        using var client = CreateClient(factory);
        using var request = new HttpRequestMessage(HttpMethod.Post, "/app-access/grant?applicationKey=reports");
        request.Headers.Authorization = new("Bearer", AccessFixture.Bearer);
        using var response = await client.SendAsync(request);
        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Empty(factory.Fixture.GrantSteps);
    }

    private static Dictionary<string, string> Change(string csrf, string role) => new()
    {
        ["__RequestVerificationToken"] = csrf, ["subject"] = "fixture-user", ["roleKey"] = role,
        ["granted"] = "true", ["totpCode"] = "012345", ["currentPassword"] = "fixture-password",
    };

    private static Task<HttpResponseMessage> SubmitAsync(HttpClient client, string action, Dictionary<string, string> fields) =>
        client.PostAsync("/app-access/" + action + "?applicationKey=reports", new FormUrlEncodedContent(fields));

    private static HttpClient CreateClient(AccessFactory factory) => factory.CreateClient(new WebApplicationFactoryClientOptions
    {
        BaseAddress = new Uri("https://localhost"),
        AllowAutoRedirect = false,
    });

    private static Dictionary<string, Microsoft.Extensions.Primitives.StringValues> ChallengeQuery(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.Redirect, response.StatusCode);
        return QueryHelpers.ParseQuery(response.Headers.Location!.Query);
    }

    private sealed class AccessFactory(bool enabled) : WebApplicationFactory<Program>
    {
        public AccessFixture Fixture { get; } = new();

        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            builder.UseEnvironment("Development");
            builder.UseSetting("Auth:Issuer", "https://idp.example.test/");
            builder.UseSetting("Auth:ApplicationAccess:Enabled", enabled.ToString());
            builder.UseSetting("Auth:ApplicationAccess:ClientSecret", "isolated-application-access-secret");
            builder.ConfigureServices(services =>
            {
                services.ConfigureAll<HttpClientFactoryOptions>(clientOptions =>
                    clientOptions.HttpMessageHandlerBuilderActions.Add(handler => handler.AdditionalHandlers.Add(new FixtureHandler(Fixture))));

                services.PostConfigure<OpenIddictClientOptions>(options =>
                {
                    var configuration = new OpenIddictConfiguration
                    {
                        Issuer = new Uri("https://idp.example.test/"),
                        AuthorizationEndpoint = new Uri("https://idp.example.test/connect/authorize"),
                        TokenEndpoint = new Uri("https://idp.example.test/connect/token"),
                    };
                    configuration.SigningKeys.Add(Fixture.SigningKey);
                    configuration.GrantTypesSupported.Add(GrantTypes.AuthorizationCode);
                    configuration.ResponseTypesSupported.Add(ResponseTypes.Code);
                    configuration.ResponseModesSupported.Add(ResponseModes.Query);
                    configuration.CodeChallengeMethodsSupported.Add(CodeChallengeMethods.Sha256);
                    configuration.TokenEndpointAuthMethodsSupported.Add(ClientAuthenticationMethods.ClientSecretPost);
                    foreach (var registration in options.Registrations)
                    {
                        registration.Configuration = configuration;
                        registration.ConfigurationManager = new StaticConfigurationManager<OpenIddictConfiguration>(configuration);
                    }
                });
            });
        }
    }

    private sealed class AccessFixture
    {
        public const string Bearer = "fixture-application-access-token";
        public SymmetricSecurityKey SigningKey { get; } = new(System.Security.Cryptography.RandomNumberGenerator.GetBytes(32));
        public string Nonce { get; set; } = "";
        public bool Revoked { get; set; }
        public ApplicationDelegationRoleDefinition? Definition { get; set; }
        public int DefinitionWrites { get; set; }
        public int TokenRequests { get; set; }
        public int AccountRequests { get; set; }
        public List<string> GrantSteps { get; } = [];
        public Guid Grant { get; } = Guid.NewGuid();
    }

    private sealed class FixtureHandler(AccessFixture fixture) : DelegatingHandler
    {
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var uri = request.RequestUri!;
            if (uri.AbsolutePath == "/connect/token")
            {
                fixture.TokenRequests++;
                var body = QueryHelpers.ParseQuery(await request.Content!.ReadAsStringAsync(cancellationToken));
                Assert.Equal(PandaAuthApplicationDelegationApi.ClientId, body["client_id"]);
                Assert.NotEmpty(body["code_verifier"].ToString());
                var identityToken = new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor
                {
                    Issuer = "https://idp.example.test/",
                    Audience = PandaAuthApplicationDelegationApi.ClientId,
                    SigningCredentials = new SigningCredentials(fixture.SigningKey, SecurityAlgorithms.HmacSha256),
                    Claims = new Dictionary<string, object> { ["sub"] = "delegated-operator", ["nonce"] = fixture.Nonce },
                });
                return Json(new { access_token = AccessFixture.Bearer, token_type = "Bearer", id_token = identityToken, expires_in = 600 });
            }

            Assert.Equal("Bearer", request.Headers.Authorization?.Scheme);
            Assert.Equal(AccessFixture.Bearer, request.Headers.Authorization?.Parameter);
            switch (uri.AbsolutePath)
            {
                case PandaAuthApplicationDelegationApi.Session:
                    var key = QueryHelpers.ParseQuery(uri.Query)["applicationKey"];
                    if (key != "reports" || fixture.Revoked) return new(HttpStatusCode.Forbidden);
                    return Json(new ApplicationDelegationSession("reports", "<script>Reports</script>", "https://reports.example.test/admin",
                        "enabled", [new ApplicationDelegationRole("viewer", "Viewer")])
                    {
                        OrdinaryRoles = fixture.Definition is { } role ? [role] : [],
                    });
                case PandaAuthApplicationDelegationApi.Account:
                    fixture.AccountRequests++;
                    Assert.Equal("a+b@example.test", QueryHelpers.ParseQuery(uri.Query)["query"]);
                    return Json(new ApplicationDelegationAccount("fixture-user", "person", true, []));
                case PandaAuthApplicationDelegationApi.MfaGrants:
                    var issue = await request.Content!.ReadFromJsonAsync<System.Text.Json.JsonElement>(cancellationToken);
                    Assert.Equal("012345", issue.GetProperty("totpCode").GetString());
                    Assert.Equal("fixture-password", issue.GetProperty("currentPassword").GetString());
                    if (issue.GetProperty("operation").GetString() != PandaAuthApplicationDelegationApi.RoleGrantOperation)
                    {
                        Assert.Equal("reviewer", issue.GetProperty("parameters").GetProperty("roleKey").GetString());
                        return Json(new { grantId = fixture.Grant });
                    }
                    fixture.GrantSteps.Add("issue");
                    Assert.Equal("fixture-user", issue.GetProperty("parameters").GetProperty("subject").GetString());
                    return Json(new { grantId = fixture.Grant });
                case PandaAuthApplicationDelegationApi.RoleDefinitions:
                    var definition = (await request.Content!.ReadFromJsonAsync<ApplicationDelegationRoleDefinitionRequest>(cancellationToken))!;
                    var create = request.Method == HttpMethod.Post;
                    Assert.Equal("reports", definition.ApplicationKey);
                    Assert.Equal("reviewer", definition.RoleKey);
                    Assert.Equal(create ? "Reviewer" : "Report reviewer", definition.DisplayName);
                    Assert.Equal(create ? "Reviews reports" : null, definition.Description);
                    if (request.Headers.TryGetValues("X-Panda-Mfa-Grant", out var definitionProof))
                    {
                        Assert.Equal(fixture.Grant.ToString(), Assert.Single(definitionProof));
                        fixture.DefinitionWrites++;
                        fixture.Definition = new(definition.RoleKey!, definition.DisplayName!, definition.Description, false);
                        return new(create ? HttpStatusCode.Created : HttpStatusCode.NoContent);
                    }
                    var definitionChallenge = Json(new
                    {
                        operation = create ? PandaAuthApplicationDelegationApi.CreateRoleOperation : PandaAuthApplicationDelegationApi.EditRoleOperation,
                        targetId = "reports",
                        parameters = new { definition.RoleKey, definition.DisplayName, definition.Description },
                    }, HttpStatusCode.Forbidden);
                    definitionChallenge.Headers.Add("X-Panda-Mfa-Grant-Required", "true");
                    return definitionChallenge;
                case PandaAuthApplicationDelegationApi.RoleGrants:
                    Assert.Equal(HttpMethod.Put, request.Method);
                    var change = await request.Content!.ReadFromJsonAsync<AdminSetApplicationRoleGrantRequest>(cancellationToken);
                    Assert.Equal(new AdminSetApplicationRoleGrantRequest("reports", "fixture-user", "viewer", true), change);
                    if (request.Headers.TryGetValues("X-Panda-Mfa-Grant", out var values))
                    {
                        fixture.GrantSteps.Add("consume");
                        Assert.Equal(fixture.Grant.ToString(), Assert.Single(values));
                        return new(HttpStatusCode.NoContent);
                    }
                    fixture.GrantSteps.Add("challenge");
                    var challenge = Json(new
                    {
                        operation = "application-delegation.role-grant", targetId = "reports",
                        parameters = new { subject = "fixture-user", roleKey = "viewer", granted = "true" },
                    }, HttpStatusCode.Forbidden);
                    challenge.Headers.Add("X-Panda-Mfa-Grant-Required", "true");
                    return challenge;
                default:
                    throw new InvalidOperationException("Unexpected upstream path: " + uri.AbsolutePath);
            }
        }

        private static HttpResponseMessage Json(object value, HttpStatusCode status = HttpStatusCode.OK)
            => new(status) { Content = JsonContent.Create(value) };
    }
}
