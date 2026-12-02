import { useId, useState, type FormEvent, type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { apiGet, serverError, type PageResult, type UserSummary } from "@/lib/api"
import { useI18n } from "@/lib/i18n"

type Props = {
  subject: string
  onSubjectChange: (subject: string) => void
  disabled: boolean
  activeOnly?: boolean
  excludedSubjects?: string[]
  children?: ReactNode
}

export default function ApplicationAccountPicker({ subject, onSubjectChange, disabled, activeOnly = true,
  excludedSubjects, children }: Props) {
  const { t } = useI18n()
  const inputId = useId()
  const selectId = useId()
  const [search, setSearch] = useState("")
  const [query, setQuery] = useState("")
  const candidates = useQuery({
    queryKey: ["application-account-candidates", query, activeOnly],
    queryFn: () => {
      const params = new URLSearchParams({ query, pageSize: "20" })
      if (activeOnly) params.set("status", "Active")
      return apiGet<PageResult<UserSummary>>(`/admin/api/users?${params}`)
    },
    enabled: query.length > 0,
    retry: false,
  })
  const available = candidates.data?.items.filter(candidate => !excludedSubjects?.includes(candidate.id))

  function searchAccounts(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    onSubjectChange("")
    setQuery(search.trim())
  }

  return (
    <>
      <form onSubmit={searchAccounts}>
        <fieldset disabled={disabled} className="flex flex-wrap items-end gap-2">
          <div className="min-w-48 flex-1 space-y-1.5">
            <Label htmlFor={inputId}>{t("用户名或邮箱")}</Label>
            <Input id={inputId} required maxLength={256} value={search} onChange={event => setSearch(event.target.value)} />
          </div>
          <Button type="submit" variant="outline">{t("查找账号")}</Button>
        </fieldset>
      </form>
      {query && candidates.isPending && <p role="status">{t("正在加载…")}</p>}
      {candidates.error && <p role="alert" className="text-destructive">{serverError(candidates.error)}</p>}
      {available?.length === 0 && <p className="text-muted-foreground">{t("没有可选账号")}</p>}
      {available && available.length > 0 && (
        <fieldset disabled={disabled} className="flex flex-wrap items-end gap-2">
          <div className="min-w-48 flex-1 space-y-1.5">
            <Label htmlFor={selectId}>{t("选择账号")}</Label>
            <select id={selectId} className="h-9 w-full rounded-md border bg-background px-2"
              value={subject} onChange={event => onSubjectChange(event.target.value)}>
              <option value="">{t("请选择")}</option>
              {available.map(candidate => <option key={candidate.id} value={candidate.id}>
                {candidate.userName}{candidate.email ? ` (${candidate.email})` : ""}
              </option>)}
            </select>
          </div>
          {children}
        </fieldset>
      )}
    </>
  )
}
