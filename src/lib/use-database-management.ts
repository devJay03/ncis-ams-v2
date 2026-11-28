import { useCallback, useEffect, useState } from 'react'
import type { AttendanceApi } from '../../shared/attendance'
import type { DatabaseManagement } from '../../shared/settings'
import { errorText } from './utils'

export function useDatabaseManagement(api: AttendanceApi) {
  const [management, setManagement] = useState<DatabaseManagement | null>(null)
  const [loadError, setLoadError] = useState('')

  const reload = useCallback(async (signal?: AbortSignal) => {
    try {
      const value = await api.getDatabaseManagement()
      if (signal?.aborted) return
      setManagement(value)
      setLoadError('')
    } catch (error) {
      if (signal?.aborted) return
      setManagement(null)
      setLoadError(errorText(error))
    }
  }, [api])

  useEffect(() => {
    const controller = new AbortController()
    void reload(controller.signal)
    return () => controller.abort()
  }, [reload])

  return { management, loadError, reload }
}
