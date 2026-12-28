import { useEffect, useRef } from "react";
import { EditorView, basicSetup } from "codemirror";

export interface PineEditorApi {
  focusPosition(line: number, column?: number): void;
  focus(): void;
}

interface PineEditorProps {
  value: string;
  onChange: (value: string) => void;
  onReady?: (api: PineEditorApi) => void;
  ariaLabel: string;
  className?: string;
}

const pineTheme = EditorView.theme(
  {
    "&": {
      backgroundColor: "#151619",
      color: "#f0f1f4",
      height: "100%",
      fontSize: "13px",
    },
    ".cm-scroller": {
      fontFamily: '"JetBrains Mono Variable", monospace',
      lineHeight: "1.65",
      overflow: "auto",
    },
    ".cm-content": {
      caretColor: "#ffffff",
      padding: "8px 0",
    },
    ".cm-gutters": {
      backgroundColor: "#151619",
      color: "#7e818c",
      border: "none",
      borderRight: "1px solid #2a2b30",
    },
    ".cm-activeLine": { backgroundColor: "#1e2025" },
    ".cm-activeLineGutter": { backgroundColor: "#1e2025", color: "#c5c6ce" },
    ".cm-selectionBackground, ::selection": { backgroundColor: "#324d81" },
    ".cm-cursor": { borderLeftColor: "#f0f1f4" },
    "&.cm-focused": { outline: "none" },
    ".cm-tooltip": {
      backgroundColor: "#1c1d20",
      border: "1px solid #34353b",
      color: "#f0f1f4",
    },
    ".cm-panels": { backgroundColor: "#141518", color: "#f0f1f4" },
  },
  { dark: true },
);

export function PineEditor({
  value,
  onChange,
  onReady,
  ariaLabel,
  className,
}: PineEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onReadyRef = useRef(onReady);
  onChangeRef.current = onChange;
  onReadyRef.current = onReady;

  useEffect(() => {
    if (!host.current) return;
    const view = new EditorView({
      parent: host.current,
      doc: value,
      extensions: [
        basicSetup,
        EditorView.lineWrapping,
        pineTheme,
        EditorView.contentAttributes.of({
          "aria-label": ariaLabel,
          spellcheck: "false",
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged)
            onChangeRef.current(update.state.doc.toString());
        }),
      ],
    });
    viewRef.current = view;
    onReadyRef.current?.({
      focusPosition(line, column) {
        const lineCount = view.state.doc.lines;
        const lineNumber = Math.min(lineCount, Math.max(1, Math.round(line)));
        const target = view.state.doc.line(lineNumber);
        const offset = Math.min(target.length, Math.max(0, (column ?? 1) - 1));
        const pos = target.from + offset;
        view.dispatch({
          selection: { anchor: pos },
          effects: EditorView.scrollIntoView(pos, { y: "center" }),
        });
        view.focus();
      },
      focus() {
        view.focus();
      },
    });
    return () => {
      viewRef.current = null;
      view.destroy();
    };
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
  }, [value]);

  return <div ref={host} className={`pine-editor ${className ?? ""}`} />;
}
