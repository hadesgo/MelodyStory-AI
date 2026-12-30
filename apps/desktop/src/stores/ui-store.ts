import { create } from "zustand";
import { persist } from "zustand/middleware";

interface UiState {
  theme: "dark" | "light";
  selectedShotId: string | null;
  taskDockExpanded: boolean;
  inspectorOpen: boolean;
  sidebarCollapsed: boolean;
  setTheme: (theme: "dark" | "light") => void;
  toggleTheme: () => void;
  selectShot: (shotId: string | null) => void;
  toggleTaskDock: () => void;
  toggleInspector: () => void;
  toggleSidebar: () => void;
}

export const useUiStore = create<UiState>()(
  persist(
    (set) => ({
      theme: "dark",
      selectedShotId: null,
      taskDockExpanded: false,
      inspectorOpen: true,
      sidebarCollapsed: false,
      setTheme: (theme) => set({ theme }),
      toggleTheme: () => set((state) => ({ theme: state.theme === "dark" ? "light" : "dark" })),
      selectShot: (selectedShotId) => set({ selectedShotId }),
      toggleTaskDock: () => set((state) => ({ taskDockExpanded: !state.taskDockExpanded })),
      toggleInspector: () => set((state) => ({ inspectorOpen: !state.inspectorOpen })),
      toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
    }),
    { name: "melodystory.ui.v1", partialize: (state) => ({ theme: state.theme, taskDockExpanded: state.taskDockExpanded, inspectorOpen: state.inspectorOpen, sidebarCollapsed: state.sidebarCollapsed }) },
  ),
);
