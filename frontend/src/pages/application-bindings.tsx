import { useState, type FormEvent } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"

import { useAuthLeaveGuard } from "@/components/patterns/auth/context"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { apiGet, apiSend, serverError } from "@/lib/api"
import { useI18n } from "@/lib/i18n"

type BindingKind = "client" | "resource"
type Binding = { kind: BindingKind; identifier: string }
const endpoint = "/admin/api/application-bindings"

export default function ApplicationBindings({ applicationKey, displayName }: { applicationKey: string; displayName: string }) {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const queryKey = ["application-bindings", applicationKey]
  const [kind, setKind] = useState<BindingKind>("client")
  const [identifier, setIdentifier] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const bindings = useQuery({
    queryKey,
    queryFn: () => apiGet<Binding[]>(`${endpoint}?${new URLSearchParams({ applicationKey })}`),
    retry: false,
  })
  useAuthLeaveGuard(busy, "正在修改应用绑定")

  async function change(method: "POST" | "DELETE", target: Binding) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await apiSend(method, endpoint, { applicationKey, ...target })
      if (method === "POST") setIdentifier("")
      await queryClient.invalidateQueries({ queryKey })
    } catch (cause) {
      setError(serverError(cause))
    } finally {
      setBusy(false)
    }
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const value = identifier.trim()
    if (value) void change("POST", { kind, identifier: value })
  }

  return (
    <section className="mt-4 space-y-3 rounded-md border p-4" aria-labelledby="application-binding-heading">
      <h2 id="application-binding-heading" className="font-medium">{t("{name} 的绑定", { name: displayName })}</h2>
      {bindings.isPending && <p role="status">{t("正在加载…")}</p>}
      {bindings.error && <p role="alert" className="text-destructive">{serverError(bindings.error)}</p>}
      {bindings.data?.length === 0 && <p className="text-muted-foreground">{t("尚未添加绑定")}</p>}
      {bindings.data && bindings.data.length > 0 && (
        <ul className="divide-y">
          {bindings.data.map(binding => (
            <li key={`${binding.kind}:${binding.identifier}`} className="flex flex-wrap items-center gap-2 py-2">
              <span className="text-muted-foreground">{t(binding.kind === "client" ? "OIDC 客户端" : "API 资源")}</span>
              <span className="min-w-0 flex-1 break-all font-mono">{binding.identifier}</span>
              <Button
                size="sm" variant="outline" disabled={busy}
                aria-label={t("解除绑定 {identifier}", { identifier: binding.identifier })}
                onClick={() => void change("DELETE", binding)}
              >{t("解除绑定")}</Button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={add}>
        <fieldset disabled={busy || !bindings.isSuccess} className="flex flex-wrap items-end gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="application-binding-kind">{t("绑定类型")}</Label>
            <select id="application-binding-kind" className="h-9 rounded-md border bg-background px-2"
              value={kind} onChange={event => setKind(event.target.value === "resource" ? "resource" : "client")}>
              <option value="client">{t("OIDC 客户端")}</option>
              <option value="resource">{t("API 资源")}</option>
            </select>
          </div>
          <div className="min-w-48 flex-1 space-y-1.5">
            <Label htmlFor="application-binding-identifier">{t("已登记标识")}</Label>
            <Input id="application-binding-identifier" value={identifier} required maxLength={512}
              placeholder={kind === "client" ? "Client ID" : t("API 受众")}
              onChange={event => setIdentifier(event.target.value)} />
          </div>
          <Button type="submit">{t("添加绑定")}</Button>
        </fieldset>
      </form>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </section>
  )
}
