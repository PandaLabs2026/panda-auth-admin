import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vitest"
import TenantApplicationAdmin from "@/components/tenant-application-admin"
import { ApiError } from "@/lib/api"
import { Providers } from "@/test/utils"

const apps = [{ instanceKey: "t0000-oasis", displayName: "Oasis Admin" }]
const account = { subject: "stable-account-id", displayName: "Ada" }

afterEach(cleanup)

async function selectApp(user: ReturnType<typeof userEvent.setup>) {
  await user.selectOptions(screen.getByRole("combobox", { name: "应用" }), "t0000-oasis")
}

it("lists only registered applications and sends a confirmed grant for the selected account", async () => {
  const user = userEvent.setup()
  const read = vi.fn()
    .mockResolvedValueOnce({ active: false, revision: 7 })
    .mockResolvedValueOnce({ active: true, revision: 8 })
  const change = vi.fn().mockResolvedValue(undefined)
  render(<Providers><TenantApplicationAdmin account={account} apps={apps} read={read} change={change} /></Providers>)

  expect(screen.getAllByRole("option").map(option => option.textContent)).toEqual(["选择应用", "Oasis Admin"])
  expect(read).not.toHaveBeenCalled()
  await selectApp(user)

  await user.click(await screen.findByRole("button", { name: "授予权限" }))
  expect(change).not.toHaveBeenCalled()
  expect(screen.getByRole("dialog")).toHaveTextContent("Ada")
  expect(screen.getByRole("dialog")).toHaveTextContent("Oasis Admin")
  await user.click(screen.getByRole("button", { name: "确认授予" }))

  expect(change).toHaveBeenCalledWith("t0000-oasis", account.subject, {
    active: true, expectedRevision: 7, operationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
  })
  expect(await screen.findByRole("button", { name: "撤销权限" })).toBeEnabled()
  expect(read).toHaveBeenCalledTimes(2)
})

it("rereads the committed state on conflict and requires a new confirmation", async () => {
  const user = userEvent.setup()
  const read = vi.fn()
    .mockResolvedValueOnce({ active: true, revision: 2 })
    .mockResolvedValueOnce({ active: false, revision: 3 })
  const change = vi.fn().mockRejectedValue(new ApiError("conflict", undefined, 409))
  render(<Providers><TenantApplicationAdmin account={account} apps={apps} read={read} change={change} /></Providers>)

  await selectApp(user)
  await user.click(await screen.findByRole("button", { name: "撤销权限" }))
  await user.click(screen.getByRole("button", { name: "确认撤销" }))

  expect(change).toHaveBeenCalledWith("t0000-oasis", account.subject, {
    active: false, expectedRevision: 2, operationId: expect.any(String),
  })
  expect(await screen.findByRole("alert")).toHaveTextContent("权限已由其他操作更新，请重新确认。")
  expect(await screen.findByRole("button", { name: "授予权限" })).toBeEnabled()
  expect(change).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
})

it("preserves the last confirmed status when the MFA flow is cancelled", async () => {
  const user = userEvent.setup()
  const read = vi.fn().mockResolvedValue({ active: false, revision: 0 })
  const change = vi.fn().mockRejectedValue(new Error("操作已取消"))
  render(<Providers><TenantApplicationAdmin account={account} apps={apps} read={read} change={change} /></Providers>)

  await selectApp(user)
  await user.click(await screen.findByRole("button", { name: "授予权限" }))
  await user.click(screen.getByRole("button", { name: "确认授予" }))

  expect(await screen.findByRole("alert")).toHaveTextContent("操作已取消")
  expect(screen.getByRole("button", { name: "授予权限" })).toBeEnabled()
  expect(screen.queryByRole("button", { name: "撤销权限" })).not.toBeInTheDocument()
  expect(read).toHaveBeenCalledTimes(1)
})

it("discards confirmation when the selected application is no longer registered", async () => {
  const user = userEvent.setup()
  const read = vi.fn().mockResolvedValue({ active: false, revision: 0 })
  const change = vi.fn()
  const anotherApp = { instanceKey: "other-registration", displayName: "Other application" }
  const view = (registrations: typeof apps) => (
    <Providers><TenantApplicationAdmin account={account} apps={registrations} read={read} change={change} /></Providers>
  )
  const { rerender } = render(view([...apps, anotherApp]))

  await selectApp(user)
  await user.click(await screen.findByRole("button", { name: "授予权限" }))
  rerender(view([anotherApp]))
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  expect(screen.getByRole("combobox", { name: "应用" })).toBeEnabled()

  rerender(view([...apps, anotherApp]))
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  expect(screen.getByRole("combobox", { name: "应用" })).toHaveValue("")
  expect(change).not.toHaveBeenCalled()
})
