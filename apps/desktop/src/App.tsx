import { Navigate, Route, Routes } from "react-router-dom";

import { WorkstationShell } from "./layout/WorkstationShell";
import { ProjectsPage } from "./pages/ProjectsPage";
import { WorkspaceSection } from "./pages/workspace/WorkspaceSection";

export function App() {
  return <Routes>
    <Route path="/" element={<ProjectsPage />} />
    <Route path="/projects/:projectId/:section" element={<WorkstationShell />}><Route index element={<WorkspaceSection />} /></Route>
    <Route path="*" element={<Navigate to="/" replace />} />
  </Routes>;
}
