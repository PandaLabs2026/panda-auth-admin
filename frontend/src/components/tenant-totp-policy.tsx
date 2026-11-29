import { useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import { ApiError, apiGet, apiSend, serverError } from "@/lib/api"
import { useI18n } from "@/lib/i18n"

type Policy = { available: boolean; required: boolean; revision: number }
type PolicyChange = Pick<Policy, "required" | "revision">

const path = "/admin/api/tenant-totp-policy"
const queryKey = ["admin", "tenant-totp-policy"] as const

export default function TenantTotpPolicy() {
  const { t } = useI18n()
  const cache = useQueryClient()
  const [draft, setDraft] = useState<PolicyChange | null>(null)
  const state = useQuery({
    queryKey,
    queryFn: () => apiGet<Policy>(path),
    retry: false,
  })
  const update = useMutation({
    mutationFn: (change: PolicyChange) => apiSend<Policy>("PUT", path, change),
    onSuccess: (data) => cache.setQueryData(queryKey, data),
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409)
        void cache.invalidateQueries({ queryKey })
    },
  })

  if (!state.data?.available) return null
  const policy = state.data
  const toggleLabel = policy.required ? t("关闭两步验证") : t("开启两步验证")
  const error = update.error instanceof ApiError && update.error.status === 409
    ? t("策略已由其他操作更新，请重新确认。")
    : update.error ? serverError(update.error) : null

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("普通用户两步验证")}</CardTitle>
        <CardDescription>{policy.required
          ? t("已开启。所有普通用户必须使用认证器登录。")
          : t("已关闭。普通用户使用密码登录。")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Button variant="outline" disabled={update.isPending || state.isFetching || state.isError} onClick={() => {
          update.reset()
          setDraft({ required: !policy.required, revision: policy.revision })
        }}>{toggleLabel}</Button>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

        <Dialog open={draft !== null} onOpenChange={(open) => { if (!open) setDraft(null) }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{draft?.required ? t("开启两步验证") : t("关闭两步验证")}</DialogTitle>
              <DialogDescription>{draft?.required
                ? t("普通用户需要重新登录。未绑认证器的用户必须先完成绑定。")
                : t("将撤销普通用户的验证器和恢复码，并要求重新登录。再次开启时需要重新绑定。")}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setDraft(null)}>{t("取消")}</Button>
              <Button disabled={!draft} onClick={() => {
                if (!draft) return
                setDraft(null)
                update.mutate(draft)
              }}>{draft?.required ? t("确认开启") : t("确认关闭")}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  )
}
