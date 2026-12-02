import { cleanup, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vitest"

import GrantDialogHost from "@/components/grant-dialog-host"
import { Providers } from "@/test/utils"
import ApplicationsPage from "./applications"

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it("authorizes registration and reloads the saved application draft", async () => {
  const application = { key: "reporting", displayName: "Reporting", adminUrl: "https://reports.example/admin" }
  const saved = { ...application, status: "draft" }
  const items: (typeof saved)[] = []
  const json = (body: unknown, status = 200, headers?: Record<string, string>) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } })
  const grant = {
    operation: "admin.applications.create",
    targetId: application.key,
    parameters: { displayName: application.displayName, adminUrl: application.adminUrl },
  }
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/admin/api/antiforgery") return json({ token: "fixture-csrf" })
    if (path === "/admin/api/mfa-grants" && init?.method === "POST") {
      expect(JSON.parse(String(init.body))).toEqual({ ...grant, totpCode: "012345" })
      return json({ grantId: "fixture-grant" })
    }
    if (path === "/admin/api/applications" && init?.method === "POST") {
      expect(new Headers(init.headers).get("X-XSRF-Token")).toBe("fixture-csrf")
      expect(JSON.parse(String(init.body))).toEqual(application)
      const grantId = new Headers(init.headers).get("X-Panda-Mfa-Grant")
      if (!grantId) return json(grant, 403, { "X-Panda-Mfa-Grant-Required": "true" })
      expect(grantId).toBe("fixture-grant")
      items.push(saved)
      return json(saved, 201)
    }
    if (path.startsWith("/admin/api/applications?")) {
      return json({ items, total: items.length, page: 1, pageSize: 20 })
    }
    throw new Error(`unexpected request: ${path}`)
  })
  vi.stubGlobal("fetch", fetch)
  render(<Providers><ApplicationsPage /><GrantDialogHost /></Providers>)

  expect(await screen.findByText("尚未登记应用")).toBeInTheDocument()
  const user = userEvent.setup()
  await user.click(screen.getByRole("button", { name: "登记应用" }))
  await user.type(screen.getByLabelText("应用标识"), application.key)
  await user.type(screen.getByLabelText("应用名称"), application.displayName)
  await user.type(screen.getByLabelText("应用 Admin 地址"), application.adminUrl)
  await user.click(screen.getByRole("button", { name: "保存草稿" }))

  await user.type(await screen.findByLabelText("输入认证器 6 位验证码"), "012345")
  await user.click(screen.getByRole("button", { name: "验证并继续" }))
  await waitFor(() => expect(screen.getByText("Reporting")).toBeInTheDocument())
  expect(screen.getByText("草稿")).toBeInTheDocument()
})


it.each([false, true])("shows the dedicated application link only when enabled (%s)", async enabled => {
  const response = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } })
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path === "/admin/api/session") {
      return response({
        subject: "system-admin", name: "System Admin", email: null, nickname: null, roles: ["admin"],
        portalHomeUrl: null, applicationAccessEnabled: enabled,
      })
    }
    if (path.startsWith("/admin/api/applications?")) {
      const items = [{ key: "reporting", displayName: "Reporting", adminUrl: "https://reports.example/admin", status: "draft" }]
      return response({ items, total: 1, page: 1, pageSize: 20 })
    }
    throw new Error(`unexpected request: ${path}`)
  }))
  render(<Providers session="fetch"><ApplicationsPage /></Providers>)
  await screen.findByText("Reporting")
  if (enabled) {
    expect(await screen.findByRole("link", { name: "应用授权入口" })).toHaveAttribute("href", "/app-access/?applicationKey=reporting")
  } else {
    expect(screen.queryByRole("link", { name: "应用授权入口" })).toBeNull()
  }
})

it("binds and removes a registered resource on the selected draft", async () => {
  const application = { key: "reporting", displayName: "Reporting", adminUrl: "https://reports.example/admin", status: "draft" }
  const bindings: { kind: string; identifier: string }[] = []
  const response = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } })
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/admin/api/antiforgery") return response({ token: "fixture-csrf" })
    if (path === "/admin/api/application-bindings" && init?.method === "POST") {
      const { applicationKey, kind, identifier } = JSON.parse(String(init.body))
      expect({ applicationKey, kind, identifier }).toEqual({ applicationKey: "reporting", kind: "resource", identifier: "reports-api" })
      bindings.push({ kind, identifier })
      return response({ kind, identifier })
    }
    if (path === "/admin/api/application-bindings" && init?.method === "DELETE") {
      expect(JSON.parse(String(init.body))).toEqual({ applicationKey: "reporting", kind: "resource", identifier: "reports-api" })
      bindings.splice(0)
      return new Response(null, { status: 204 })
    }
    if (path === "/admin/api/application-bindings?applicationKey=reporting") return response(bindings)
    if (path.startsWith("/admin/api/applications?")) return response({ items: [application], total: 1, page: 1, pageSize: 20 })
    throw new Error(`unexpected request: ${path}`)
  })
  vi.stubGlobal("fetch", fetch)
  render(<Providers><ApplicationsPage /></Providers>)
  const user = userEvent.setup()
  await user.click(await screen.findByRole("button", { name: "管理绑定" }))
  await screen.findByText("尚未添加绑定")
  await user.selectOptions(screen.getByLabelText("绑定类型"), "resource")
  await user.type(screen.getByLabelText("已登记标识"), "reports-api")
  await user.click(screen.getByRole("button", { name: "添加绑定" }))
  expect(await screen.findByText("reports-api")).toBeInTheDocument()
  await user.click(screen.getByRole("button", { name: "解除绑定 reports-api" }))
  expect(await screen.findByText("尚未添加绑定")).toBeInTheDocument()
})

it("assigns an existing application administrator and reflects enabled state", async () => {
  const application = { key: "reporting", displayName: "Reporting", adminUrl: "https://reports.example/admin", status: "draft" }
  const administrators: { subject: string; userName: string; eligible: boolean }[] = []
  const response = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
  vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/admin/api/antiforgery") return response({ token: "fixture-csrf" })
    if (path.startsWith("/admin/api/applications?")) return response({ items: [application], total: 1, page: 1, pageSize: 20 })
    if (path.startsWith("/admin/api/users?")) return response({ items: [{ id: "user-123", userName: "operator" }] })
    if (path === "/admin/api/application-administrators?applicationKey=reporting") return response(administrators)
    if (path === "/admin/api/application-administrators" && init?.method === "POST") {
      expect(JSON.parse(String(init.body))).toEqual({ applicationKey: "reporting", subject: "user-123" })
      administrators.push({ subject: "user-123", userName: "operator", eligible: true })
      return response(administrators[0], 201)
    }
    if (path === "/admin/api/application-state" && init?.method === "PUT") {
      expect(JSON.parse(String(init.body))).toEqual({ applicationKey: "reporting", status: "enabled" })
      application.status = "enabled"
      return response(application)
    }
    throw new Error(`unexpected request: ${path}`)
  }))
  render(<Providers><ApplicationsPage /></Providers>)
  const user = userEvent.setup()
  await user.click(await screen.findByRole("button", { name: "管理应用" }))
  await user.type(screen.getByLabelText("用户名或邮箱"), "operator")
  await user.click(screen.getByRole("button", { name: "查找账号" }))
  await screen.findByRole("option", { name: "operator" })
  await user.selectOptions(screen.getByLabelText("选择账号"), "user-123")
  await user.click(screen.getByRole("button", { name: "指定应用管理员" }))
  await screen.findByRole("button", { name: "撤销 operator 的委派" })
  await user.click(screen.getByRole("button", { name: "启用应用" }))
  expect(await screen.findByText("已启用")).toBeInTheDocument()
})

it("creates an application role for a bound resource and delegates it to a selected administrator", async () => {
  const application = { key: "reporting", displayName: "Reporting", adminUrl: "https://reports.example/admin", status: "draft" }
  const roles: { roleKey: string; displayName: string; protected: boolean; resources: string[] }[] = []
  const delegated: string[] = []
  const response = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
  vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/admin/api/antiforgery") return response({ token: "fixture-csrf" })
    if (path.startsWith("/admin/api/applications?")) return response({ items: [application], total: 1, page: 1, pageSize: 20 })
    if (path === "/admin/api/application-bindings?applicationKey=reporting") return response([{ kind: "resource", identifier: "reports-api" }])
    if (path === "/admin/api/application-administrators?applicationKey=reporting") {
      return response([{ subject: "user-123", userName: "operator", eligible: true }])
    }
    if (path === "/admin/api/application-roles?applicationKey=reporting") return response(roles)
    if (path === "/admin/api/application-roles" && init?.method === "POST") {
      const role = { roleKey: "reviewer", displayName: "Reviewer", protected: false, resources: ["reports-api"] }
      expect(JSON.parse(String(init.body))).toEqual({ applicationKey: "reporting", ...role })
      roles.push(role)
      return response(role, 201)
    }
    if (path === "/admin/api/application-role-delegations?applicationKey=reporting&subject=user-123") return response(delegated)
    if (path === "/admin/api/application-role-delegations" && init?.method === "PUT") {
      expect(JSON.parse(String(init.body))).toEqual({
        applicationKey: "reporting", subject: "user-123", roleKey: "reviewer", allowed: true,
      })
      delegated.push("reviewer")
      return new Response(null, { status: 204 })
    }
    throw new Error(`unexpected request: ${path}`)
  }))
  render(<Providers><ApplicationsPage /></Providers>)
  const user = userEvent.setup()
  await user.click(await screen.findByRole("button", { name: "应用角色" }))
  await screen.findByRole("checkbox", { name: "reports-api" })
  await user.type(screen.getByLabelText("角色标识"), "reviewer")
  await user.type(screen.getByLabelText("角色名称"), "Reviewer")
  await user.click(screen.getByRole("checkbox", { name: "reports-api" }))
  await user.click(screen.getByRole("button", { name: "创建角色" }))
  expect(await screen.findByText("Reviewer")).toBeInTheDocument()
  await user.selectOptions(screen.getByLabelText("应用管理员"), "user-123")
  await user.click(await screen.findByRole("button", { name: "允许授予 Reviewer" }))
  expect(await screen.findByRole("button", { name: "取消授予 Reviewer" })).toBeInTheDocument()
})

it("configures resources for a delegated draft before showing its delegation control", async () => {
  const application = { key: "reporting", displayName: "Reporting", adminUrl: "https://reports.example/admin", status: "draft" }
  const draft = { roleKey: "reviewer", displayName: "Reviewer", protected: false, resources: [] as string[], description: "Reviews reports" }
  const response = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } })
  vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/admin/api/antiforgery") return response({ token: "fixture-csrf" })
    if (path.startsWith("/admin/api/applications?")) return response({ items: [application], total: 1, page: 1, pageSize: 20 })
    if (path === "/admin/api/application-bindings?applicationKey=reporting") return response([{ kind: "resource", identifier: "reports-api" }])
    if (path === "/admin/api/application-administrators?applicationKey=reporting")
      return response([{ subject: "user-123", userName: "operator", eligible: true }])
    if (path === "/admin/api/application-roles?applicationKey=reporting") return response([draft])
    if (path === "/admin/api/application-role-delegations?applicationKey=reporting&subject=user-123") return response([])
    if (path === "/admin/api/application-roles" && init?.method === "PUT") {
      expect(JSON.parse(String(init.body))).toEqual({ applicationKey: "reporting", roleKey: "reviewer", resources: ["reports-api"] })
      draft.resources = ["reports-api"]
      return new Response(null, { status: 204 })
    }
    throw new Error(`unexpected request: ${path}`)
  }))
  render(<Providers><ApplicationsPage /></Providers>)
  const user = userEvent.setup()
  await user.click(await screen.findByRole("button", { name: "应用角色" }))
  expect(await screen.findByText("Reviews reports")).toBeInTheDocument()
  await user.selectOptions(await screen.findByLabelText("应用管理员"), "user-123")
  expect(screen.queryByRole("button", { name: "允许授予 Reviewer" })).toBeNull()
  const setup = screen.getByText("配置适用资源")
  await user.click(setup)
  const form = within(setup.closest("details")!)
  await user.click(form.getByRole("checkbox", { name: "reports-api" }))
  await user.click(form.getByRole("button", { name: "保存适用资源" }))
  expect(await screen.findByRole("button", { name: "允许授予 Reviewer" })).toBeInTheDocument()
})

it("assigns and revokes an application role for the selected account", async () => {
  const application = { key: "reporting", displayName: "Reporting", adminUrl: "https://reports.example/admin", status: "enabled" }
  let granted = false
  const response = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } })
  vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/admin/api/antiforgery") return response({ token: "fixture-csrf" })
    if (path.startsWith("/admin/api/applications?")) return response({ items: [application], total: 1, page: 1, pageSize: 20 })
    if (path === "/admin/api/application-bindings?applicationKey=reporting") return response([])
    if (path === "/admin/api/application-administrators?applicationKey=reporting") return response([])
    if (path === "/admin/api/application-roles?applicationKey=reporting") {
      return response([{ roleKey: "admin", displayName: "Report admin", protected: true, resources: ["reports-api"] }])
    }
    if (path.startsWith("/admin/api/users?")) return response({ items: [{ id: "user-123", userName: "operator" }] })
    if (path === "/admin/api/application-role-grants?applicationKey=reporting&subject=user-123") return response(granted ? ["admin"] : [])
    if (path === "/admin/api/application-role-grants" && init?.method === "PUT") {
      expect(JSON.parse(String(init.body))).toEqual({
        applicationKey: "reporting", subject: "user-123", roleKey: "admin", granted: !granted,
      })
      granted = !granted
      return new Response(null, { status: 204 })
    }
    throw new Error(`unexpected request: ${path}`)
  }))
  render(<Providers><ApplicationsPage /></Providers>)
  const user = userEvent.setup()
  await user.click(await screen.findByRole("button", { name: "应用角色" }))
  await user.type(await screen.findByLabelText("用户名或邮箱"), "operator")
  await user.click(screen.getByRole("button", { name: "查找账号" }))
  await screen.findByRole("option", { name: "operator" })
  await user.selectOptions(screen.getByLabelText("选择账号"), "user-123")
  await user.click(await screen.findByRole("button", { name: "授予 Report admin" }))
  await user.click(await screen.findByRole("button", { name: "撤销 Report admin" }))
  expect(await screen.findByRole("button", { name: "授予 Report admin" })).toBeInTheDocument()
})
