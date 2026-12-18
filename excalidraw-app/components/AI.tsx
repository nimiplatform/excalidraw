import {
  DiagramToCodePlugin,
  TTDDialog,
  useOnExcalidrawStateChange,
} from "@excalidraw/excalidraw";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { cacheMermaidChunks } from "../data/cacheMermaidChunks";
import { TTDIndexedDBAdapter } from "../data/TTDStorage";
import { NIMI_SLOT_MAIN } from "../nimi/runtime";
import {
  runNimiDiagramToCode,
  runNimiTextToDiagram,
} from "../nimi/text-ai";

import "./NimiSidebarPanels.scss";

export const AIComponents = ({
  excalidrawAPI,
}: {
  excalidrawAPI: ExcalidrawImperativeAPI;
}) => {
  useOnExcalidrawStateChange(
    (appState) => appState.openDialog?.name === "ttd",
    (isTTDDialogOpen) => {
      if (isTTDDialogOpen) {
        cacheMermaidChunks();
      }
    },
  );

  return (
    <>
      <DiagramToCodePlugin
        generate={async ({ frame, children, onPartial }) => {
          return runNimiDiagramToCode({
            frame,
            children,
            appState: excalidrawAPI.getAppState(),
            files: excalidrawAPI.getFiles(),
            onPartial,
          });
        }}
      />

      <TTDDialog
        onTextSubmit={runNimiTextToDiagram}
        renderWelcomeScreen={() => (
          <div className="nimi-ttd-welcome">
            <h3 className="nimi-ttd-welcome__title">
              Text to Diagram via Nimi Runtime
            </h3>
            <nimi-model-pill slot-id={NIMI_SLOT_MAIN} />
            <p className="nimi-ttd-welcome__desc">
              Describe a flowchart, system architecture, or sequence diagram and
              Excalidraw will stream Mermaid syntax from your Nimi PC and render
              it into editable hand-drawn shapes.
            </p>
            <ul className="nimi-ttd-welcome__examples">
              <li>
                &ldquo;Draw a 3-tier web app architecture with CDN, API Gateway,
                Auth, and Postgres&rdquo;
              </li>
              <li>
                &ldquo;Sequence diagram for OAuth PKCE sign-in between Browser,
                App, and Auth Server&rdquo;
              </li>
            </ul>
          </div>
        )}
        persistenceAdapter={TTDIndexedDBAdapter}
      />
    </>
  );
};
