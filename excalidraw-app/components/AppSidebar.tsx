import { DefaultSidebar, Sidebar } from "@excalidraw/excalidraw";
import {
  MagicIcon,
  save,
} from "@excalidraw/excalidraw/components/icons";
import { useUIAppState } from "@excalidraw/excalidraw/context/ui-appState";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { NimiAIStudioPanel } from "./NimiAIStudioPanel";
import { NimiDrawingsPanel } from "./NimiDrawingsPanel";

import "./AppSidebar.scss";

export const NIMI_DRAWINGS_SIDEBAR_TAB = "nimi-drawings";
export const NIMI_AI_SIDEBAR_TAB = "nimi-ai";

export const AppSidebar = ({
  excalidrawAPI,
}: {
  excalidrawAPI: ExcalidrawImperativeAPI | null;
}) => {
  const { openSidebar } = useUIAppState();

  return (
    <DefaultSidebar>
      <DefaultSidebar.TabTriggers>
        <Sidebar.TabTrigger
          tab={NIMI_DRAWINGS_SIDEBAR_TAB}
          title="Nimi PC Drawings"
          aria-label="Nimi PC Drawings"
          style={{
            opacity: openSidebar?.tab === NIMI_DRAWINGS_SIDEBAR_TAB ? 1 : 0.6,
          }}
        >
          {save}
        </Sidebar.TabTrigger>
        <Sidebar.TabTrigger
          tab={NIMI_AI_SIDEBAR_TAB}
          title="Nimi AI Studio"
          aria-label="Nimi AI Studio"
          style={{
            opacity: openSidebar?.tab === NIMI_AI_SIDEBAR_TAB ? 1 : 0.6,
          }}
        >
          {MagicIcon}
        </Sidebar.TabTrigger>
      </DefaultSidebar.TabTriggers>
      <Sidebar.Tab tab={NIMI_DRAWINGS_SIDEBAR_TAB}>
        <NimiDrawingsPanel excalidrawAPI={excalidrawAPI} />
      </Sidebar.Tab>
      <Sidebar.Tab tab={NIMI_AI_SIDEBAR_TAB}>
        <NimiAIStudioPanel excalidrawAPI={excalidrawAPI} />
      </Sidebar.Tab>
    </DefaultSidebar>
  );
};
