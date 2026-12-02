import { useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"

import ApplicationAccountPicker from "./application-account-picker"

import { useAuthLeaveGuard } from "@/components/patterns/auth/context"
import { Button } from "@/components/ui/button"
import { apiGet, apiSend, serverError } from "@/lib/api"
import { useI18n } from "@/lib/i18n"

const endpoint = "/admin/api/application-role-grants"

export default function ApplicationRoleGrants({ applicationKey, roles }: {
  applicationKey: string
  roles: { roleKey: string; displayName: string }[]
}) {
  const { t } = useI18n()
  const client = useQueryClient()
  const [subject, setSubject] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const grantsKey = ["application-role-grants", applicationKey, subject]
  const grants = useQuery({
    queryKey: grantsKey,
    queryFn: () => apiGet<string[]>(`${endpoint}?${new URLSearchParams({ applicationKey, subject })}`),
    enabled: subject !== "",
    retry: false,
  })
  const grantedKeys = grants.data
  useAuthLeaveGuard(busy, "正在修改人员授权")

  async function setGrant(roleKey: string, granted: boolean) {
    setBusy(true)
    setError(null)
    try {
      await apiSend("PUT", endpoint, { applicationKey, subject, roleKey, granted })
      await client.invalidateQueries({ queryKey: grantsKey })
    } catch (cause) {
      setError(serverError(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="space-y-2 border-t pt-3" aria-labelledby="application-role-grants-heading">
      <h3 id="application-role-grants-heading" className="font-medium">{t("人员授权")}</h3>
      <ApplicationAccountPicker subject={subject} onSubjectChange={value => { setSubject(value); setError(null) }}
        disabled={busy} activeOnly={false} />
      {subject && grants.isPending && <p role="status">{t("正在加载…")}</p>}
      {grants.error && <p role="alert" className="text-destructive">{serverError(grants.error)}</p>}
      {grantedKeys && roles.map(role => {
        const granted = grantedKeys.includes(role.roleKey)
        return (
          <div key={role.roleKey} className="flex flex-wrap items-center justify-between gap-2">
            <span>{role.displayName}</span>
            <Button size="sm" variant="outline" disabled={busy}
              aria-label={t(granted ? "撤销 {name}" : "授予 {name}", { name: role.displayName })}
              onClick={() => void setGrant(role.roleKey, !granted)}>
              {t(granted ? "撤销角色" : "授予角色")}
            </Button>
          </div>
        )
      })}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </section>
  )
}
