import { useQuery, useQueryClient } from "@tanstack/react-query"
import ConfirmAction from "@/components/patterns/ConfirmAction"
import { Button } from "@/components/ui/button"
import { ApiError, apiGet, apiSend, serverError } from "@/lib/api"
import { useI18n } from "@/lib/i18n"

type PlatformAccess = { enabled: boolean }

export function UserPlatformAccess({ userId, accountLabel, readOnly }: {
  userId: string
  accountLabel: string
  readOnly: boolean
}) {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const queryKey = ["user-platform-access", userId]
  const path = `/admin/api/users/${encodeURIComponent(userId)}/platform-access`
  const access = useQuery({
    queryKey,
    queryFn: async () => {
      try {
        return await apiGet<PlatformAccess>(path)
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null
        throw error
      }
    },
    retry: false,
  })

  if (access.isError) return <p role="alert" className="sm:col-span-2">{serverError(access.error)}</p>
  if (!access.data) return null

  const enabled = access.data.enabled
  const label = enabled ? t("撤销平台访问资格") : t("授予平台访问资格")

  return (
    <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
      <span>{enabled ? t("平台访问已启用") : t("仅可访问公众应用")}</span>
      {!readOnly && (
        <ConfirmAction
          trigger={<Button variant="outline" size="sm">{label}</Button>}
          title={enabled
            ? t("撤销 {name} 的平台访问资格？", { name: accountLabel })
            : t("授予 {name} 平台访问资格？", { name: accountLabel })}
          description={enabled
            ? t("现有平台会话会失效，公众应用仍可使用。")
            : t("用户将获得登录平台应用的资格，应用仍按各自角色和验证规则放行。")}
          confirmLabel={label}
          cancelLabel={t("取消")}
          successMessage={t("平台访问资格已更新")}
          destructive={enabled}
          onConfirm={async () => {
            try {
              const result = await apiSend<PlatformAccess>("PUT", path, { enabled: !enabled })
              queryClient.setQueryData(queryKey, result)
            } catch (error) {
              throw new Error(serverError(error))
            }
          }}
        />
      )}
    </div>
  )
}
