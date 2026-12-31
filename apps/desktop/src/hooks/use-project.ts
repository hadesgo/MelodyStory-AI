import { useQuery } from "@tanstack/react-query";

import { api } from "../services/desktop/api";
import { queryKeys } from "../services/query/query-client";

export function useProjects() {
  return useQuery({ queryKey: queryKeys.projects, queryFn: () => api.projects.list() });
}

export function useProjectRegistryIssues() {
  return useQuery({ queryKey: [...queryKeys.projects, "issues"], queryFn: () => api.projects.registryIssues() });
}

export function useProject(projectId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.project(projectId ?? ""),
    queryFn: () => api.projects.open(projectId!),
    enabled: Boolean(projectId),
    refetchInterval: (query) => query.state.data?.tasks.some((task) => task.status === "queued" || task.status === "running") ? 450 : false,
  });
}

export function useServiceStatus() {
  return useQuery({ queryKey: queryKeys.service, queryFn: () => api.system.status(), refetchInterval: 15_000 });
}

export function useModels() {
  return useQuery({ queryKey: queryKeys.models, queryFn: () => api.system.models(), staleTime: 30_000 });
}

export function useResources() {
  return useQuery({ queryKey: queryKeys.resources, queryFn: () => api.system.resources(), refetchInterval: 10_000 });
}
