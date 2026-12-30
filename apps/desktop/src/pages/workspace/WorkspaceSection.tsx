import { useParams } from "react-router-dom";

import type { WorkspaceSection as SectionId } from "@melodystory/shared-types";

import { OverviewPage } from "./OverviewPage";
import { MusicPage } from "./MusicPage";
import { StoryPage } from "./StoryPage";
import { VisualPage } from "./VisualPage";
import { StoryboardPage } from "./StoryboardPage";
import { GenerationPage } from "./GenerationPage";
import { EditPage } from "./EditPage";
import { ModelsPage } from "./ModelsPage";
import { SettingsPage } from "./SettingsPage";

const pages: Record<SectionId, React.ComponentType> = { overview: OverviewPage, music: MusicPage, story: StoryPage, visual: VisualPage, storyboard: StoryboardPage, generation: GenerationPage, edit: EditPage, models: ModelsPage, settings: SettingsPage };

export function WorkspaceSection() {
  const { section = "overview" } = useParams(); const Page = pages[section as SectionId] ?? OverviewPage;
  return <Page />;
}
