import { cleanup, render, screen, waitFor } from "@testing-library/react"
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
