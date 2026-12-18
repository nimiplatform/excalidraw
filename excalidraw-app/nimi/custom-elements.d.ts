import type {
  NimiModelPillIntrinsicProps,
  NimiShellElement,
  NimiShellIntrinsicProps,
} from "@nimiplatform/app-shell";
import type { DetailedHTMLProps, HTMLAttributes, Ref } from "react";

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "nimi-shell": DetailedHTMLProps<
        HTMLAttributes<NimiShellElement> &
          NimiShellIntrinsicProps & {
            ref?: Ref<NimiShellElement>;
          },
        NimiShellElement
      >;
      "nimi-model-pill": DetailedHTMLProps<
        HTMLAttributes<HTMLElement> & NimiModelPillIntrinsicProps,
        HTMLElement
      >;
    }
  }
}
