import type { StorageConfig, StorageKey, StorageSetterValue, StorageValue } from './storage'

import { useCallback, useEffect, useState } from 'react'

import { storage } from './config'

export type StorageHookState = {
  error: unknown
  loaded: boolean
}

export function useStorage<K extends StorageKey<typeof storage.config>>(
  key: K,
  initialValue: StorageValue<typeof storage.config, K> = storage.config[key].default,
): [
  StorageValue<typeof storage.config, K>,
  (value: StorageSetterValue<typeof storage.config, K>) => Promise<void>,
  () => Promise<void>,
  StorageHookState,
] {
  type Value = StorageValue<typeof storage.config, K>
  const defaultValue = storage.config[key]?.default as Value
  const [value, setValue] = useState<Value>(initialValue)
  const [state, setState] = useState<StorageHookState>({ error: null, loaded: false })

  useEffect(() => {
    let cancelled = false
    let updatedFromEvent = false
    let unlisten: (() => void) | undefined

    setState({ error: null, loaded: false })

    storage
      .get(key, { throwOnError: true })
      .then(storedValue => {
        if (!cancelled && !updatedFromEvent) {
          setValue(storedValue)
          setState({ error: null, loaded: true })
        }
      })
      .catch(error => {
        console.warn(`[storage hook] Error loading storage value for key ${String(key)}:`, error)
        if (!cancelled && !updatedFromEvent) {
          setState({ error, loaded: false })
        }
      })

    storage
      .onKeyChange(key, nextValue => {
        if (!cancelled) {
          updatedFromEvent = true
          setValue(nextValue ?? defaultValue)
          setState({ error: null, loaded: true })
        }
      })
      .then(nextUnlisten => {
        unlisten = nextUnlisten
      })
      .catch(error => {
        console.warn(`[storage hook] Error subscribing to storage value for key ${String(key)}:`, error)
      })

    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [defaultValue, key])

  const setStoredValue = useCallback(
    async (next: StorageSetterValue<typeof storage.config, K>) => {
      const nextValue =
        typeof next === 'function'
          ? await (
              next as (
                current: StorageValue<typeof storage.config, K>,
              ) => StorageValue<typeof storage.config, K> | Promise<StorageValue<typeof storage.config, K>>
            )(await storage.get(key))
          : next

      await storage.set(key, nextValue)
      setValue(nextValue ?? defaultValue)
      setState({ error: null, loaded: true })
    },
    [defaultValue, key],
  )

  const reset = useCallback(async () => {
    await storage.remove(key)
    setValue(defaultValue)
    setState({ error: null, loaded: true })
  }, [defaultValue, key])

  return [value, setStoredValue, reset, state]
}

export type UseStorageConfig = StorageConfig
