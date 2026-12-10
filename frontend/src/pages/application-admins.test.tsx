import { cleanup, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vitest"

import { Providers } from "@/test/utils"
import ApplicationAdminsPage from "./application-admins"

const path = "/admin/api/tenant-application-admin/apps"
const app = { instanceKey: "test-app", displayName: "Test App", writesEnabled: false }
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } })

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it("shows the selected application's administrators in the panel and returns focus", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    if (input === path) return json([app])
    if (input.startsWith(path + "/test-app/accounts-v2?")) {
      return json({ items: [{ subject: "u1", displayName: "alice", revision: 1 }], total: 1, page: 1, pageSize: 20 })
    }
    throw new Error("Unexpected request: " + input)
  }))
  const user = userEvent.setup()
  render(<Providers><ApplicationAdminsPage /></Providers>)
  const row = await screen.findByRole("button", { name: "Test App" })
  row.focus()
  await user.keyboard("{Enter}")
  const panel = await screen.findByRole("dialog", { name: "Test App" })
  expect(await within(panel).findByText("alice")).toBeInTheDocument()
  expect(within(panel).queryByRole("button", { name: "撤销权限" })).not.toBeInTheDocument()
  await user.keyboard("{Escape}")
  await waitFor(() => expect(panel).not.toBeInTheDocument())
  await waitFor(() => expect(row).toHaveFocus())
})

it("binds a grant to the selected app and replays the identical operation after MFA", async () => {
  const { currentGrant, resolveGrant } = await import("@/lib/grant-flow")
  const writes: RequestInit[] = []
  const accountPath = path + "/test-app/accounts/u1"
  const page = (items: unknown[]) => ({ items, total: items.length, page: 1, pageSize: 20 })
  let granted = false
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    if (input === path) return json([{ ...app, writesEnabled: true }])
    if (input === "/admin/api/antiforgery") return json({ token: "csrf" })
    if (input.startsWith(path + "/test-app/accounts-v2?"))
      return json(page(granted ? [{ subject: "u1", displayName: "alice", revision: 8 }] : []))
    if (input.startsWith("/admin/api/v2/users?")) return json(page([{ id: "u1", displayName: "alice" }]))
    if (input === accountPath) {
      if (init?.method !== "PUT") return json({ active: granted, revision: granted ? 8 : 7 })
      writes.push(init)
      if (!new Headers(init.headers).has("X-Panda-Mfa-Grant")) {
        const body = JSON.parse(String(init.body))
        return new Response(JSON.stringify({
          operation: "admin.tenant.update-application-admin", targetId: "u1", passwordRequired: true,
          parameters: { tenant: "t0000", instanceKey: "test-app", active: "true", expectedRevision: "7", operationId: body.operationId },
        }), { status: 403, headers: { "X-Panda-Mfa-Grant-Required": "true" } })
      }
      granted = true
      return json({ active: true, revision: 8 })
    }
    throw new Error("Unexpected request: " + input)
  }))
  const user = userEvent.setup()
  render(<Providers><ApplicationAdminsPage /></Providers>)
  await user.click(await screen.findByRole("button", { name: "Test App" }))
  await user.type(screen.getByLabelText("搜索可授权账号"), "alice")
  await user.click(screen.getByRole("button", { name: "搜索" }))
  await user.click(await screen.findByRole("button", { name: "alice · u1" }))
  await user.click(await screen.findByRole("button", { name: "授予权限" }))
  await user.click(screen.getByRole("button", { name: "确认授予" }))
  await waitFor(() => expect(currentGrant()).toMatchObject({ targetId: "u1", parameters: { instanceKey: "test-app" } }))
  expect(writes).toHaveLength(1)
  resolveGrant("fixture-proof")
  expect(await screen.findByRole("button", { name: "管理权限" })).toBeEnabled()
  expect(writes).toHaveLength(2)
  expect(writes[1].body).toBe(writes[0].body)
  expect(new Headers(writes[1].headers).get("X-Panda-Mfa-Grant")).toBe("fixture-proof")
})

it("shows an empty list when the deployment has no tenant application administration", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    if (input === path) return new Response(null, { status: 404 })
    throw new Error("Unexpected request: " + input)
  }))
  render(<Providers><ApplicationAdminsPage /></Providers>)
  expect(await screen.findByText("没有可管理的应用")).toBeInTheDocument()
  expect(screen.queryByRole("alert")).not.toBeInTheDocument()
})
