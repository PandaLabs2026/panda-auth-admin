import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vitest"
import { Providers } from "@/test/utils"
import TenantTotpPolicy from "@/components/tenant-totp-policy"
import { apiGet, apiSend } from "@/lib/api"

vi.mock("@/lib/api", async (load) => ({
  ...await load<typeof import("@/lib/api")>(),
  apiGet: vi.fn(),
  apiSend: vi.fn(),
}))

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

it("requires confirmation and sends the current revision to enable the tenant policy", async () => {
  const user = userEvent.setup()
  vi.mocked(apiGet).mockResolvedValue({ available: true, required: false, revision: 7 })
  vi.mocked(apiSend).mockResolvedValue({ available: true, required: true, revision: 8 })
  render(<Providers><TenantTotpPolicy /></Providers>)

  await user.click(await screen.findByRole("button", { name: "开启两步验证" }))
  expect(apiSend).not.toHaveBeenCalled()
  await user.click(screen.getByRole("button", { name: "确认开启" }))

  expect(apiSend).toHaveBeenCalledWith("PUT", "/admin/api/tenant-totp-policy", { required: true, revision: 7 })
  expect(await screen.findByRole("button", { name: "关闭两步验证" })).toBeInTheDocument()
})
