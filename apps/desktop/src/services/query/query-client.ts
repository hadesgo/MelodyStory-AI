import { QueryClient } from "@tanstack/react-query";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 8_000, refetchOnWindowFocus: false, retry: 1 },
    mutations: { retry: 0 },
  },
});

export const queryKeys = {
  projects: ["projects"] as const,
  project: (projectId: string) => ["project", projectId] as const,
  taskLogs: (projectId: string, taskId: string) => ["task-logs", projectId, taskId] as const,
  versions: (projectId: string) => ["versions", projectId] as const,
  models: ["models"] as const,
  resources: ["resources"] as const,
  service: ["service-status"] as const,
};
