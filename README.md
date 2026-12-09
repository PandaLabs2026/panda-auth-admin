# panda-auth-admin

**PandaAuth by Panda Labs** · [简体中文](README.zh-CN.md)

**Official page [pandalabs.cc](https://pandalabs.cc/products/panda-auth/)** · Chinese site [pandalabs.cn](https://pandalabs.cn/products/panda-auth/) · [PandaLabs product suite](https://pandalabs.cc/products/)

> The PandaAuth suite is currently in **Community Preview 0.2.0-preview.1** — deployed in production and open to early community users. The stable Community Release 1.0.0 has not shipped yet. Access is by invitation or request.

## Responsibility and boundaries

PandaAuth administration uses a .NET 10 BFF and React 19 frontend. Production path: `/admin`; backend binding: 127.0.0.1:9006. Management data is intended to flow through Server Admin APIs rather than direct database access.

The frontend is based on [panda-webapp-template](https://github.com/PandaLabs2026/panda-webapp-template) **v0.5.2** (alignment batch 2026-10-16): canonical template files (`ui/`, `patterns/`, `lib/i18n|notify`, `hooks/`, `typeset.css`) are copied verbatim; app identity stays in the token layer (PandaAuth steel-blue theme) and the BFF contract layer (`lib/api.ts` antiforgery two-hop + MFA step-up + 401 full-page redirect). The session layer adapts the BFF in `lib/auth.ts` while the component layer keeps the template shapes (AppLayout/NavUser/CommandPalette/RequireAuth/ConfirmAction/FilterToolbar/notify). Semantic badges (success/warning) are an app-level component (the canonical Badge has no such variants). Server error-code EN dictionary lives in `src/i18n/en-server.json`; UI strings EN dictionary in `src/i18n/en.json` (natural keys — the Chinese string is the key).

Template alignment (v0.6.18, `537cf18dad30aa499ad27ecfbcca16f950db4eeb`): the sidebar, NavUser, MetricCard and DataTable follow the published template, including 220px desktop width and 2px menu spacing. Shared auth files are synchronized through the registered auth pipeline; `auth-ui-source.json` records their exact source. AppLayout retains product branding and BFF logout error handling, omits the template-version footer, and uses the current navigation title. The audit list opens a read-only ContextPanel using already visible fields; user and client administration retain their established guarded workspaces.

The product-adapted AppLayout incorporates the `navigationLabel` contract from template v0.6.19 (`59e6dcbae38d56deb016ecf2c57e3a08719f6ceb`); AppShell supplies the localized label while the existing product adaptations remain in place.

## Current implementation and limitations

The [backend](src/PandaAuth.Admin/Program.cs) runs as a first-party OIDC client: `GET /admin/challenge` is the authentication challenge endpoint (authorization code + PKCE), with cookie sessions and antiforgery tokens. The [login page](frontend/src/pages/login.tsx) at `/admin/login` navigates to the challenge endpoint — automatically when carrying a `returnUrl`; no credentials are entered on this site.

Health path `/admin/healthz` and antiforgery endpoint `/admin/api/antiforgery` exist. User, client, role and audit management pages are implemented. Cookie/antiforgery configuration is not proof of completed security acceptance.

The template NotificationBell (notification center) is not wired: the BFF has no notifications endpoint yet; pending a backend capability project.

## Prerequisites, build and run

Use the .NET SDK selected by [global.json](global.json) (currently 10.0.112 with latestFeature roll-forward). This repository has no cross-repository source dependency and can be built without the private coordination repository. Commands below run from this repository root.

Use Node 24 and pnpm 12.21.0 for the frontend, matching the Docker build environment. The npm scripts bootstrap the pinned pnpm version. There is no cross-repository ProjectReference. Frontend output is written to the BFF's `wwwroot/admin`.

```bash
dotnet build PandaAuth.Admin.slnx
cd frontend
npm run deps:ci
npm run build
cd ..
dotnet run --project src/PandaAuth.Admin
```

After building, http://localhost:9006/admin/ shows the admin SPA and `/admin/challenge` starts the OIDC login challenge. For frontend hot reload, use another terminal starting at the repository root:

```bash
cd frontend
npm run dev
```

The frontend uses port 5171 and proxies APIs to 9006. Full backend login is not implemented; rendering a page is not integration acceptance.

## Oasis Admin access for the platform account

Set `Auth__OasisAdminOperatorSubject` on platform PandaAuth Admin to the designated administrator’s platform subject ID. Leaving it empty hides the action. The administrator can open their own account details, select **Grant Oasis Admin access**, and complete the operation-specific MFA challenge to add `oasis-admin-operator`. The role change revokes the account’s tokens and requires signing in again. The action is hidden on tenant hosts.

## Roadmap and governance

Product roadmap, release gates and community/commercial boundaries remain maintainer-governed until a formal public release. This README documents only the independently reproducible admin build boundary.

- [Security](SECURITY.md): selected private reporting channel, enablement unverified; no public vulnerability details.
- [Contributing](CONTRIBUTING.md): repository-specific checks and the shared contribution policy.
- [MIT License](LICENSE) for project-owned code/documentation, subject to [license scope](LICENSING.md); third-party terms remain applicable and brand images are excluded.

## Production bridge proxy configuration

Production topology and release commands are maintained in the sibling meta repository's
`deploy/README.md`. The default bridge stack sets both `PANDA_AUTH_TENANT_NETWORK_MODE=bridge`
and `PANDA_AUTH_TRUSTED_PROXY` to the allocation's exact IPv4 network gateway.
Subnet peers and loopback are not trusted in bridge mode. The application's image defaults
are development defaults, not production port assignments.

Dependency updates use `npm run deps:install`. Both `deps:ci` and `deps:install` run capacity preflight before invoking pnpm. Dependency updates use the committed `frontend/pnpm-lock.yaml`.
