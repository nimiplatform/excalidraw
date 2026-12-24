# Excalidraw

Excalidraw is a hand-drawn virtual whiteboard for sketching diagrams, architecture maps, UI wireframes, and visual notes on Nimi Desktop and Hosted Web. Every core canvas capability—drawing tools, shape libraries, undo/redo, dark mode, and local `.excalidraw`, PNG, and SVG import/export—opens immediately without a login wall, while AI generation and Nimi PC drawing storage connect on demand through your Nimi PC.

## First steps

1. Open Excalidraw and start sketching on the canvas right away in Guest Preview mode—no sign-in is required to draw, import/export `.excalidraw`, PNG, or SVG files, or browse libraries.
2. To generate a diagram from a prompt, open **Text to Diagram** (from the More Tools menu or Command Palette), enter your prompt, and confirm connection in Nimi Center when prompted.
3. To turn a hand-drawn UI wireframe into interactive HTML, select your sketch and use **Wireframe to Code** (`Magic Frame`).
4. Open the **Nimi AI** sidebar tab to **Explain Canvas** (summarize the current canvas or selection and optionally drop a summary note onto the board) or **Generate Illustration** directly onto the canvas.
5. Open the **Nimi PC** sidebar tab to save, open, and organize named drawings in your Nimi PC managed storage.

## Models and configuration

All AI routing and provider credentials live in Nimi Center on your Nimi PC—Excalidraw never requests or stores external API keys.

- **Diagram & Wireframe AI (`main`, required for AI):** Powers Text-to-Diagram (Mermaid generation), Wireframe-to-Code (HTML generation from drawn wireframes), and Canvas Explainer.
- **Canvas Illustration (`illustration`, optional):** Powers AI Illustration generation directly onto the whiteboard canvas. Text-to-Diagram, Wireframe-to-Code, and Canvas Explainer continue to work even when this slot is unset.

## Data handling and storage

- **Guest Preview (before connecting Nimi):** Active canvas drafts, embedded images, shape libraries, and Text-to-Diagram chat history stay locally in your browser (`localStorage` and IndexedDB) and are **never** automatically uploaded to Nimi PC.
- **Nimi PC Drawings (on-demand):** When you explicitly save or open drawings in the **Nimi PC** sidebar tab, `.excalidraw` snapshots (including embedded images) are stored in your Nimi PC Runtime managed asset storage (`assets`) alongside a lightweight drawing index.
- **Guest isolation and sign-out:** Connecting Nimi PC never silently merges or overwrites your local guest draft; you explicitly choose when to save the current canvas to Nimi PC. On sign-out, account switch, or revocation, in-flight AI streams and image jobs are aborted and cached Nimi PC drawing lists are cleared immediately.

## Known limitations

- **Interactive session execution:** AI text streams and illustration jobs run while the app tab stays open. Closing or reloading cancels in-flight requests cleanly.
- **Separate Desktop and Web partitions:** Nimi Desktop (`managed-web`) and Hosted Web (`web`) use separate Runtime storage registrations. To move a drawing between them, export and import a `.excalidraw` file.
- **Vision support in Wireframe-to-Code:** Wireframe-to-Code sends both the rendered frame image and structured element layout. If your configured `main` model is text-only, Excalidraw automatically falls back to generating HTML from the extracted wireframe structure and labels.

## Help and source

- Adapted repository: https://github.com/nimiplatform/excalidraw
- Issue tracker and support: [Nimi Issues](https://github.com/nimiplatform/nimi/issues)
- Upstream Excalidraw project (MIT): https://github.com/excalidraw/excalidraw
