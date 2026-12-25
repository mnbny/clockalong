import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo } from 'react'

import { queryKeys } from '../lib/query-client'
import { clockify } from '../services/clockify/client'
import { useClockifySync } from '../services/clockify/sync'
import { useStorage } from '../services/storage/useStorage'
import { useAppAuth } from './useAppAuth'
import { useAppInit } from './useAppInit'

export function useClockifyDefaults() {
  const appInitializationState = useAppInit()
  const authState = useAppAuth()
  const [clockifyDefaultProject, setClockifyDefaultProject] = useStorage('clockifyDefaultProject')
  const enabled =
    !appInitializationState.value.appInitializing && !authState.loading && authState.value.clockifyAuthenticated

  const { selectedWorkspace } = useClockifySync()
  const projectsQuery = useClockifyProjects(enabled ? selectedWorkspace?.id : undefined)
  const firstProject = useMemo(() => {
    if (!selectedWorkspace?.id) {
      return null
    }

    const project = projectsQuery.data?.find(candidate => candidate.id && candidate.name)

    if (!project?.id || !project.name) {
      return null
    }

    return {
      projectId: project.id,
      projectName: project.name,
      workspaceId: selectedWorkspace.id,
      workspaceName: selectedWorkspace.name ?? 'Clockify workspace',
    }
  }, [projectsQuery.data, selectedWorkspace])

  useEffect(() => {
    if (!enabled || !firstProject || clockifyDefaultProject) {
      return
    }

    void setClockifyDefaultProject(firstProject).catch(error => {
      console.warn('[clockify api] Could not initialize default Clockify project:', error)
    })
  }, [clockifyDefaultProject, enabled, firstProject, setClockifyDefaultProject])
}

export function useClockifyProjects(workspaceId?: string) {
  return useQuery({
    enabled: Boolean(workspaceId),
    queryKey: queryKeys.clockify.projects({
      params: { workspaceId },
    }),
    queryFn: () =>
      clockify.getProjects({
        params: { workspaceId: workspaceId! },
        queries: {
          archived: false,
          page: 1,
          'page-size': 100,
          'sort-column': 'NAME',
          'sort-order': 'ASCENDING',
        },
      }),
    retry: 1,
    staleTime: 5 * 60_000,
  })
}
