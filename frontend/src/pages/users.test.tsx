import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { currentGrant, resolveGrant } from "@/lib/grant-flow"
import { Providers } from "@/test/utils"
import { afterEach, describe, expect, it, vi } from "vitest"

import UsersPage from "./users"
import type { UserDetail, UserSummary } from "@/lib/api"

const summary = (id: string, displayName: string): UserSummary => ({
  id,
  displayName,
  email: `${displayName}@example.com`,
  status: 0,
  createdAt: "2026-01-01T00:00:00Z",
})

const detail = (id: string, displayName: string): UserDetail => ({
  ...summary(id, displayName),
  emailConfirmed: true,
  roles: [],
  lockoutEnd: null,
  accessFailedCount: 0,
  twoFactorEnabled: false,
  registerChannel: 0,
  updatedAt: "2026-01-01T00:00:00Z",
})

const list = { items: [summary("u-1", "alice"), summary("u-2", "bob")], total: 2, page: 1, pageSize: 20 }

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } })
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe("UsersPage detail ordering", () => {
  it("does not restore a stale detail when a superseding open finishes first", async () => {
    let resolveFirstDetail: ((response: Response) => void) | undefined
    let resolveFirstClaims: ((response: Response) => void) | undefined
    const firstDetail = new Promise<Response>((resolve) => { resolveFirstDetail = resolve })
    const firstClaims = new Promise<Response>((resolve) => { resolveFirstClaims = resolve })

    vi.stubGlobal("fetch", vi.fn((path: string) => {
      if (path === "/admin/api/session") return Promise.resolve(json({ subject: "admin-1", name: null, email: null, nickname: null, roles: ["admin"] }))
      if (path.startsWith("/admin/api/v2/users?")) return Promise.resolve(json(list))
      // alice 的详情慢（先点开、后被 bob 抢占），claims 同挂起。
      if (path === "/admin/api/v2/users/u-1") return firstDetail
      if (path === "/admin/api/users/u-1/claims") return firstClaims
      if (path === "/admin/api/v2/users/u-2") return Promise.resolve(json(detail("u-2", "bob")))
      if (path === "/admin/api/users/u-2/claims") return Promise.resolve(json([]))
      return Promise.reject(new Error(`unexpected request: ${path}`))
    }))
    const user = userEvent.setup()

    // 选中详情由 URL 参数驱动(#27),需要 Router 上下文。
    render(<Providers><UsersPage /></Providers>)
    await user.click(await screen.findByText("alice"))
    await user.click(await screen.getByText("bob"))

    expect(await screen.findByText("账号详情 · bob")).toBeInTheDocument()

    // bob 之后 alice 的慢响应才回来：乱序守卫必须丢弃，不得把详情覆盖回 alice。
    resolveFirstDetail?.(json(detail("u-1", "alice")))
    resolveFirstClaims?.(json([]))
    // 真实定时器让步：被丢弃的续体若未被守卫拦截，会在此窗口内完成 setState 覆盖。
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(screen.queryByText("账号详情 · alice")).not.toBeInTheDocument()
    expect(screen.getByText("账号详情 · bob")).toBeInTheDocument()
  })
})

describe("UsersPage revoke tokens", () => {
  it("confirms via AlertDialog then calls revoke-tokens", async () => {
    // 注意:getSession 的模块级缓存使本文件第二个测试复用第一个测试的会话响应。
    const fetchMock = vi.fn((path: string) => {
      if (path.startsWith("/admin/api/v2/users?")) return Promise.resolve(json(list))
      if (path === "/admin/api/v2/users/u-1") return Promise.resolve(json(detail("u-1", "alice")))
      if (path === "/admin/api/users/u-1/claims") return Promise.resolve(json([]))
      if (path === "/admin/api/antiforgery") return Promise.resolve(json({ token: "csrf-token" }))
      if (path === "/admin/api/users/u-1/revoke-tokens") return Promise.resolve(json(detail("u-1", "alice")))
      return Promise.reject(new Error(`unexpected request: ${path}`))
    })
    vi.stubGlobal("fetch", fetchMock)
    const user = userEvent.setup()

    render(<Providers><UsersPage /></Providers>)
    await user.click(await screen.findByText("alice"))
    await user.click(await screen.findByRole("button", { name: "下线全部会话" }))

    // #30:先弹确认,不直接发请求。
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([p]) => p === "/admin/api/users/u-1/revoke-tokens")).toBe(false)

    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "下线全部会话" }))
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([p]) => p === "/admin/api/users/u-1/revoke-tokens")).toBe(true),
    )
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument())
  })
})

describe("UsersPage email activation", () => {
  it("creates an account with an email and omits legacy credentials", async () => {
    const writes: unknown[] = []
    vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
      if (path === "/admin/api/session") return json({ subject: "admin-1", roles: ["admin"] })
      if (path.startsWith("/admin/api/v2/users?")) return json(list)
      if (path.endsWith("/antiforgery")) return json({ token: "csrf-token" })
      if (path === "/admin/api/v2/users" && init?.method === "POST") {
        writes.push(JSON.parse(String(init.body)))
        return json({ id: "u-invited", email: "invited@example.test", password: null })
      }
      if (path === "/admin/api/v2/users/u-invited") return json(detail("u-invited", "invited"))
      if (path.endsWith("/claims") || path.endsWith("/sessions")) return json([])
      return new Response(null, { status: 404 })
    }))
    const user = userEvent.setup()
    render(<Providers><UsersPage /></Providers>)

    await user.click(await screen.findByRole("button", { name: "新建用户" }))
    expect(screen.queryByLabelText("用户名 *")).not.toBeInTheDocument()
    expect(screen.queryByLabelText("初始密码")).not.toBeInTheDocument()
    await user.type(screen.getByLabelText("激活邮箱"), "invited@example.test")
    await user.click(screen.getByRole("button", { name: /^创建$/ }))
    await waitFor(() => expect(writes).toEqual([{
      email: "invited@example.test", displayName: null,
    }]))
  })
})

describe("UsersPage assisted email recovery", () => {
  it("sends the new address to the selected account without using the profile PATCH", async () => {
    const writes: { path: string; body: unknown }[] = []
    vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
      if (path === "/admin/api/session") return json({ subject: "admin-1", roles: ["admin"] })
      if (path.startsWith("/admin/api/v2/users?")) return json(list)
      if (path === "/admin/api/v2/users/u-1") return json(detail("u-1", "alice"))
      if (path.endsWith("/claims") || path.endsWith("/sessions")) return json([])
      if (path.endsWith("/antiforgery")) return json({ token: "csrf-token" })
      if (init?.method === "POST" || init?.method === "PATCH") {
        writes.push({ path, body: JSON.parse(String(init.body)) })
        return new Response(null, { status: 204 })
      }
      return new Response(null, { status: 404 })
    }))
    const user = userEvent.setup()
    render(<Providers><UsersPage /></Providers>)

    await user.click(await screen.findByText("alice"))
    await user.click(await screen.findByRole("button", { name: "发起邮箱恢复" }))
    const dialog = within(await screen.findByRole("dialog", { name: "发起邮箱恢复" }))
    expect(dialog.getByRole("button", { name: "发送恢复令牌" })).toBeDisabled()
    await user.type(dialog.getByLabelText("新邮箱"), "replacement@example.test")
    await user.click(dialog.getByRole("button", { name: "发送恢复令牌" }))
    await waitFor(() => expect(writes).toEqual([{
      path: "/admin/api/users/u-1/email-recovery", body: { newEmail: "replacement@example.test" },
    }]))
  })
})

describe("UsersPage deactivate", () => {
  it("requires the manually entered account ID and submits that exact value", async () => {
    const writes: unknown[] = []
    vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
      if (path === "/admin/api/session") return json({ subject: "admin-1", roles: ["admin"] })
      if (path.startsWith("/admin/api/v2/users?")) return json(list)
      if (path === "/admin/api/v2/users/u-1") return json(detail("u-1", "alice"))
      if (path.endsWith("/claims") || path.endsWith("/sessions")) return json([])
      if (path.endsWith("/antiforgery")) return json({ token: "csrf-token" })
      if (path === "/admin/api/v2/users/u-1/deactivate") {
        writes.push(JSON.parse(String(init?.body)))
        return new Response(null, { status: 204 })
      }
      return new Response(null, { status: 404 })
    }))

    const user = userEvent.setup()
    render(<Providers><UsersPage /></Providers>)
    await user.click(await screen.findByText("alice"))
    await user.click(await screen.findByRole("button", { name: "注销账号" }))

    const dialog = within(await screen.findByRole("dialog", { name: "注销账号 alice？" }))
    const confirmation = dialog.getByRole("textbox")
    const submit = dialog.getByRole("button", { name: "注销账号" })
    await user.type(confirmation, "alice")
    expect(submit).toBeDisabled()
    await user.clear(confirmation)
    await user.type(confirmation, "u-1")
    await user.click(submit)
    await waitFor(() => expect(writes).toEqual([{ confirmUserId: "u-1" }]))
  })
})

describe("Designated role actions", () => {
  const label = "授予 Oasis 管理员访问权限"
  function setup(subject = "u-1", eligible = true, cloud = false, initial = ["admin"]) {
    let roles = initial
    const writes: RequestInit[] = []
    vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
      const user = { ...detail("u-1", "alice"), roles }
      if (path === "/admin/api/session") return json({ subject, name: null, email: null, nickname: null,
        roles: ["admin"], portalHomeUrl: null, canAssignOasisOperator: eligible, canManageCloudAdmin: cloud })
      if (path.startsWith("/admin/api/v2/users?")) return json(list)
      if (path === "/admin/api/v2/users/u-1") return json(user)
      if (path.endsWith("/claims") || path.endsWith("/sessions")) return json([])
      if (path.endsWith("/antiforgery")) return json({ token: "csrf-token" })
      if (path === "/admin/api/users/u-1/roles" && init?.method === "PUT") {
        writes.push(init)
        if (!new Headers(init.headers).has("X-Panda-Mfa-Grant")) {
          return new Response(JSON.stringify({ operation: "user.update_roles", targetId: subject }), {
            status: 403, headers: { "X-Panda-Mfa-Grant-Required": "true" },
          })
        }
        roles = JSON.parse(String(init.body)).roles
        return json({ ...user, roles })
      }
      throw new Error("unexpected request: " + path)
    }))
    render(<Providers session="fetch" initialEntries={["/?user=u-1"]}><UsersPage /></Providers>)
    return { writes, addRole: (role: string) => { roles = [...roles, role] } }
  }

  it.each([["u-2", true], ["u-1", false]] as const)("hides cloud access for %s with eligibility %s", async (subject, cloud) => {
    setup(subject, true, cloud)
    await screen.findByText("admin")
    expect(screen.queryByRole("button", { name: "授予云平台管理员" })).not.toBeInTheDocument()
  })

  it("aborts cloud-admin changes when roles change during MFA", async () => {
    const { writes, addRole } = setup("u-1", false, true)
    const user = userEvent.setup()
    const name = "授予云平台管理员"
    await user.click(await screen.findByRole("button", { name }))
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name }))
    await waitFor(() => expect(currentGrant()?.targetId).toBe("u-1"))
    addRole("support")
    act(() => resolveGrant("test-grant"))
    await screen.findByText("账号或角色已变化，请重新确认。")
    expect(writes).toHaveLength(1)
  })

  it.each([false, true])("changes only cloud-admin after MFA (revoke %s)", async revoke => {
    const before = ["admin", "support"]
    const after = [...before, "cloud-admin"]
    const { writes } = setup("u-1", false, true, revoke ? after : before)
    const name = revoke ? "撤销云平台管理员" : "授予云平台管理员"
    const user = userEvent.setup()
    await user.click(await screen.findByRole("button", { name }))
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name }))
    await waitFor(() => expect(currentGrant()?.targetId).toBe("u-1"))
    expect(JSON.parse(String(writes[0].body)).roles).toEqual(revoke ? before : after)
    act(() => resolveGrant("test-grant"))
    await waitFor(() => expect(writes).toHaveLength(2))
    expect(JSON.parse(String(writes[1].body)).roles).toEqual(revoke ? before : after)
  })

  it.each([["u-2", true], ["u-1", false]])("hides the action for subject %s with eligibility %s", async (subject, eligible) => {
    setup(subject, eligible)
    await screen.findByText("账号详情 · alice")
    expect(screen.queryByRole("button", { name: label })).not.toBeInTheDocument()
  })

  it.each([false, true])("preserves roles across the MFA prompt (concurrent edit %s)", async changed => {
    const { writes, addRole } = setup()
    const user = userEvent.setup()
    await user.click(await screen.findByRole("button", { name: label }))
    addRole("support")
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: label }))
    await waitFor(() => expect(currentGrant()?.targetId).toBe("u-1"))
    expect(JSON.parse(String(writes[0].body)).roles).toEqual(["admin", "support", "oasis-admin-operator"])
    if (changed) addRole("auditor")
    act(() => resolveGrant("test-grant"))
    if (changed) {
      await screen.findByText("账号或角色已变化，请重新确认。")
      expect(writes).toHaveLength(1)
    } else {
      await screen.findByText("oasis-admin-operator")
      expect(writes).toHaveLength(2)
      expect(screen.queryByRole("button", { name: label })).not.toBeInTheDocument()
    }
  })
})

describe("UsersPage sorting", () => {
  it("writes whitelist sort params into the list request", async () => {
    const fetchMock = vi.fn((path: string) => {
      if (path.startsWith("/admin/api/v2/users?")) return Promise.resolve(json(list))
      return Promise.reject(new Error(`unexpected request: ${path}`))
    })
    vi.stubGlobal("fetch", fetchMock)
    const user = userEvent.setup()

    render(<Providers><UsersPage /></Providers>)
    await user.click(await screen.findByRole("button", { name: /显示名/ }))
    await screen.findByText("alice")

    // #31:排序进服务端参数(sort/dir 进 URL 由路由层保证)。
    const listPath = fetchMock.mock.calls.map(([p]) => String(p)).find((p) => p.includes("orderBy=displayName"))
    expect(listPath).toContain("order=asc")
  })
})

describe("UsersPage sessions panel", () => {
  it("renders valid sessions from the read-only view", async () => {
    vi.stubGlobal("fetch", vi.fn((path: string) => {
      if (path.startsWith("/admin/api/v2/users?")) return Promise.resolve(json(list))
      if (path === "/admin/api/v2/users/u-1") return Promise.resolve(json(detail("u-1", "alice")))
      if (path === "/admin/api/users/u-1/claims") return Promise.resolve(json([]))
      if (path === "/admin/api/users/u-1/sessions") {
        return Promise.resolve(json([
          { id: "rt-1", clientId: "admin-web", type: "refresh_token", creationDate: "2026-10-01T00:00:00Z", expirationDate: "2026-10-15T00:00:00Z" },
        ]))
      }
      return Promise.reject(new Error(`unexpected request: ${path}`))
    }))
    const user = userEvent.setup()

    render(<Providers><UsersPage /></Providers>)
    await user.click(await screen.findByText("alice"))

    // #30 后半:详情卡下的只读会话面板,独立加载。
    expect(await screen.findByText("在线会话")).toBeInTheDocument()
    expect(await screen.findByText("admin-web")).toBeInTheDocument()
  })
})

describe("UsersPage long identifiers", () => {
  it("users keep long IDs inside the table container", async () => {
    const longId = `user-${"x".repeat(96)}`
    const longList = { items: [summary(longId, longId)], total: 1, page: 1, pageSize: 20 }
    vi.stubGlobal("fetch", vi.fn((path: string) => {
      if (path === "/admin/api/session") return Promise.resolve(json({ subject: "admin-1", name: null, email: null, nickname: null, roles: ["admin"] }))
      if (path.startsWith("/admin/api/v2/users?")) return Promise.resolve(json(longList))
      return Promise.reject(new Error(`unexpected request: ${path}`))
    }))

    const { container } = render(<Providers><UsersPage /></Providers>)

    expect(await screen.findByText(longId)).toBeInTheDocument()
    const tableContainer = container.querySelector('[data-slot="table-container"]')
    expect(tableContainer).toHaveClass("overflow-x-auto")
  })
})

describe("UsersPage claim delete busy guard", () => {
  const userClaims = [
    { id: 1, userId: "u-1", claimType: "panda:a", claimValue: "v1", scope: "api" },
    { id: 2, userId: "u-1", claimType: "panda:b", claimValue: "v2", scope: "api" },
  ]

  it("disables row delete triggers while an add-claim request is in flight", async () => {
    let finish!: (value: Response) => void
    const pendingPost = new Promise<Response>((resolve) => { finish = resolve })
    let claims = userClaims
    const fetchMock = vi.fn((path: string, options?: RequestInit) => {
      if (path === "/admin/api/antiforgery") return Promise.resolve(json({ token: "csrf-token" }))
      if (path.startsWith("/admin/api/v2/users?")) return Promise.resolve(json(list))
      if (path === "/admin/api/v2/users/u-1") return Promise.resolve(json(detail("u-1", "alice")))
      if (path === "/admin/api/users/u-1/sessions") return Promise.resolve(json([]))
      if (path === "/admin/api/users/u-1/claims" && options?.method === "POST") {
        claims = [...claims, { id: 3, userId: "u-1", claimType: "panda:c", claimValue: "v3", scope: "api" }]
        return pendingPost
      }
      if (path === "/admin/api/users/u-1/claims") return Promise.resolve(json(claims))
      return Promise.reject(new Error(`unexpected request: ${path}`))
    })
    vi.stubGlobal("fetch", fetchMock)
    const user = userEvent.setup()

    render(<Providers><UsersPage /></Providers>)
    await user.click(await screen.findByText("alice"))

    const triggers = await screen.findAllByRole("button", { name: "删除" })
    expect(triggers).toHaveLength(2)

    await user.type(await screen.findByLabelText("值"), "v3")
    await user.click(screen.getByRole("button", { name: "添加" }))

    // 添加请求在途:行内删除确认入口一并冻结
    expect(screen.getByRole("button", { name: "添加" })).toBeDisabled()
    for (const trigger of screen.getAllByRole("button", { name: "删除" })) {
      expect(trigger).toBeDisabled()
    }

    await act(async () => { finish(json({ id: 3, userId: "u-1", claimType: "panda:c", claimValue: "v3", scope: "api" })); await pendingPost })
    await waitFor(() => expect(screen.getByRole("button", { name: "添加" })).toBeEnabled())
    await waitFor(() => expect(screen.getAllByRole("button", { name: "删除" })).toHaveLength(3))
  })

  it("freezes add entry and other delete triggers while a delete request is in flight", async () => {
    let finish!: (value: Response) => void
    const pendingDelete = new Promise<Response>((resolve) => { finish = resolve })
    let claims = userClaims
    const fetchMock = vi.fn((path: string, options?: RequestInit) => {
      if (path === "/admin/api/antiforgery") return Promise.resolve(json({ token: "csrf-token" }))
      if (path.startsWith("/admin/api/v2/users?")) return Promise.resolve(json(list))
      if (path === "/admin/api/v2/users/u-1") return Promise.resolve(json(detail("u-1", "alice")))
      if (path === "/admin/api/users/u-1/sessions") return Promise.resolve(json([]))
      if (path === "/admin/api/users/u-1/claims/1" && options?.method === "DELETE") {
        claims = claims.filter((claim) => claim.id !== 1)
        return pendingDelete
      }
      if (path === "/admin/api/users/u-1/claims") return Promise.resolve(json(claims))
      return Promise.reject(new Error(`unexpected request: ${path}`))
    })
    vi.stubGlobal("fetch", fetchMock)
    const user = userEvent.setup()

    render(<Providers><UsersPage /></Providers>)
    await user.click(await screen.findByText("alice"))

    const triggers = await screen.findAllByRole("button", { name: "删除" })
    expect(triggers).toHaveLength(2)
    // 对话框为 Radix modal,打开后页面内容对 getByRole 不可见——先取引用再断言。
    const addButton = screen.getByRole("button", { name: "添加" })
    await user.click(triggers[0]!)
    await user.click(await screen.findByTestId("confirm-action-confirm"))

    // 删除请求在途:另一行删除入口与添加按钮均禁用(防重入)
    expect(screen.getByTestId("confirm-action-confirm")).toBeDisabled()
    expect(addButton).toBeDisabled()
    expect(triggers[1]).toBeDisabled()

    await act(async () => { finish(json(null)); await pendingDelete })
    await waitFor(() => expect(screen.getByRole("button", { name: "添加" })).toBeEnabled())
    expect(screen.queryByText("panda:a")).not.toBeInTheDocument()
    expect(screen.getByText("panda:b")).toBeInTheDocument()
  })
})

it("rebases edited fields after a stale write without sending the old display name", async () => {
  const attempts: { tag: string | null; body: unknown }[] = []
  const user = userEvent.setup()
  vi.stubGlobal("fetch", vi.fn(async (path: string, options?: RequestInit) => {
    if (path === "/admin/api/session") return json({ subject: "admin-1", name: null, email: null, nickname: null, roles: ["admin"], portalHomeUrl: null })
    if (path.startsWith("/admin/api/v2/users?")) return json(list)
    if (path === "/admin/api/v2/users/u-1") return Response.json(
      { ...detail("u-1", "alice"), displayName: attempts.length ? "Me updated" : "Original" },
      { headers: { ETag: attempts.length ? '"new"' : '"old"' } },
    )
    if (path === "/admin/api/antiforgery") return json({ token: "csrf-token" })
    if (path === "/admin/api/users/u-1/profile" && options?.method === "PATCH") {
      attempts.push({ tag: new Headers(options.headers).get("If-Match"), body: JSON.parse(String(options.body)) })
      if (attempts.length === 1) return Response.json({ title: "资料已更新，请重新核对并保存" }, { status: 412 })
      return json(detail("u-1", "alice"))
    }
    return json([])
  }))

  render(<Providers><UsersPage /></Providers>)
  await user.click(await screen.findByText("alice"))
  await user.click(await screen.findByRole("button", { name: "编辑资料" }))
  const email = screen.getByLabelText("邮箱")
  await user.clear(email)
  await user.type(email, "new@example.test")
  await user.click(screen.getByRole("button", { name: /^保存$/ }))
  await waitFor(() => expect(screen.getByLabelText("显示名")).toHaveValue("Me updated"))
  expect(email).toHaveValue("new@example.test")
  expect(attempts).toEqual([{ tag: '"old"', body: { email: "new@example.test" } }])
  await user.click(screen.getByRole("button", { name: /^保存$/ }))
  await waitFor(() => expect(attempts[1]).toEqual({ tag: '"new"', body: { email: "new@example.test" } }))
})

describe("tenant application administrator access", () => {
  const applicationsPath = "/admin/api/tenant-application-admin/apps"
  const accessPath = applicationsPath + "/t0000-oasis/accounts/u-1"

  function setup(registrationStatus: number) {
    const fetchMock = vi.fn(async (path: string) => {
      if (path.startsWith("/admin/api/v2/users?")) return json(list)
      if (path === "/admin/api/v2/users/u-1") return json(detail("u-1", "alice"))
      if (path.endsWith("/claims") || path.endsWith("/sessions")) return json([])
      if (path === applicationsPath) return registrationStatus === 200
        ? json([{ instanceKey: "t0000-oasis", displayName: "Oasis Admin" }])
        : new Response(null, { status: registrationStatus })
      if (path === accessPath) return json({ active: true, revision: 7 })
      throw new Error("unexpected request: " + path)
    })
    vi.stubGlobal("fetch", fetchMock)
    render(<Providers initialEntries={["/?user=u-1"]}><UsersPage /></Providers>)
    return fetchMock
  }

  it("shows account permissions and links to the selected application", async () => {
    setup(200)
    const user = userEvent.setup()
    await user.selectOptions(await screen.findByRole("combobox", { name: "应用" }), "t0000-oasis")
    expect(await screen.findByText("已授予管理员权限")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "打开应用管理" })).toHaveAttribute("href", "/application-admins?app=t0000-oasis")
    expect(screen.queryByRole("button", { name: "撤销权限" })).not.toBeInTheDocument()
  })

  it.each([403, 404])("keeps account details usable when the application list returns %s", async status => {
    const fetchMock = setup(status)
    await screen.findByText("账号详情 · alice")
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(applicationsPath, expect.anything()))
    expect(screen.queryByRole("heading", { name: "应用管理员权限" })).not.toBeInTheDocument()
  })
})
