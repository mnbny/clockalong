import type { ReactNode } from 'react'

import { IconAlertTriangle, IconCheck, IconInfoCircle, IconX } from '@tabler/icons-react'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { type ExternalToast, toast, Toaster } from 'sonner'

type AppToastLevel = 'error' | 'info' | 'success' | 'warning'

type AppToastOptions = Pick<ExternalToast, 'id' | 'duration' | 'position' | 'icon'> & {
  action?: {
    label: ReactNode
    onClick: () => Promise<void> | void
  }
  onCancel?: () => void
  description?: ReactNode
}

export function AppToaster() {
  return <Toaster position="bottom-right" visibleToasts={4} gap={10} toastOptions={{ unstyled: true }} />
}

export const appToast = {
  dismiss: toast.dismiss,
  downloaded: showDownloadToast,
  error: (message: ReactNode, options?: AppToastOptions) => showAppToast('error', message, options),
  info: (message: ReactNode, options?: AppToastOptions) => showAppToast('info', message, options),
  success: (message: ReactNode, options?: AppToastOptions) => showAppToast('success', message, options),
  warning: (message: ReactNode, options?: AppToastOptions) => showAppToast('warning', message, options),
}

function showDownloadToast(message: string, path: string | undefined) {
  if (!path) return appToast.info('Download requested')

  return appToast.success(message, {
    description: <span className="break-all">Downloads/{path.split('/').pop()}</span>,
    action: {
      label: 'Show in Finder',
      async onClick() {
        try {
          await revealItemInDir(path)
        } catch {
          appToast.error('Could not show the file in Finder. Check your Downloads folder.')
        }
      },
    },
  })
}

function showAppToast(level: AppToastLevel, message: ReactNode, options: AppToastOptions = {}) {
  const { action, onCancel, description, icon, ...toastOptions } = options
  return toast.custom(
    toastId => (
      <div
        role="alert"
        className={`alert ${getAlertClassName(level)} max-w-sm ${onCancel ? 'gap-2' : 'items-start'} shadow-lg`}>
        {icon ?? getToastIcon(level)}
        <div className="min-w-0">
          <div className="text-sm leading-5 font-medium">{message}</div>
          {!!description && <div className="mt-1 text-xs leading-5">{description}</div>}
        </div>
        <div className="flex items-center gap-2">
          {!!action && (
            <button className="btn btn-sm" type="button" onClick={action.onClick}>
              {action.label}
            </button>
          )}
          {onCancel ? (
            <button className="btn btn-ghost btn-sm text-inherit" type="button" onClick={onCancel}>
              Cancel
            </button>
          ) : (
            <button
              className="btn btn-square btn-ghost btn-xs text-inherit"
              type="button"
              aria-label="Dismiss notification"
              onClick={() => toast.dismiss(toastId)}>
              <IconX className="size-4" />
            </button>
          )}
        </div>
      </div>
    ),
    { ...toastOptions, dismissible: !onCancel },
  )
}

function getAlertClassName(level: AppToastLevel) {
  switch (level) {
    case 'error':
      return 'alert-error'
    case 'info':
      return 'alert-info'
    case 'success':
      return 'alert-success'
    case 'warning':
      return 'alert-warning'
  }
}

function getToastIcon(level: AppToastLevel) {
  switch (level) {
    case 'error':
      return <IconX className="size-5" />
    case 'info':
      return <IconInfoCircle className="size-5" />
    case 'success':
      return <IconCheck className="size-5" />
    case 'warning':
      return <IconAlertTriangle className="size-5" />
  }
}
