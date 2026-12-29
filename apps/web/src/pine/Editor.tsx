import { useEffect, useRef } from "react";
import { EditorView, basicSetup } from "codemirror";
import {
  HighlightStyle,
  LanguageSupport,
  StreamLanguage,
  syntaxHighlighting,
  type StreamParser,
} from "@codemirror/language";
import type { StringStream } from "@codemirror/streamparser";
import { tags } from "@lezer/highlight";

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

interface PineState {
  afterDot: boolean;
}

const PINE_KEYWORDS = new Set([
  "if",
  "else",
  "for",
  "while",
  "switch",
  "case",
  "default",
  "break",
  "continue",
  "return",
  "var",
  "varip",
  "const",
  "and",
  "or",
  "not",
  "import",
  "export",
  "type",
  "method",
  "indicator",
  "strategy",
  "library",
]);

const PINE_NAMESPACES = new Set([
  "ta",
  "math",
  "input",
  "strategy",
  "color",
  "request",
  "syminfo",
  "timeframe",
  "barstate",
  "session",
  "dayofweek",
  "chart",
  "array",
  "matrix",
  "map",
  "str",
  "runtime",
  "log",
  "label",
  "line",
  "box",
  "table",
]);

const PINE_BUILTINS = new Set([
  "true",
  "false",
  "na",
  "open",
  "high",
  "low",
  "close",
  "volume",
  "time",
  "time_close",
  "bar_index",
  "last_bar_index",
]);

function isQuote(value: string | undefined): boolean {
  return value === '"' || value === "'";
}

const pineParser: StreamParser<PineState> = {
  name: "pine",
  startState: () => ({ afterDot: false }),
  tokenTable: {
    pineFunction: tags.function(tags.variableName),
    pineNamespace: tags.namespace,
  },
  token(stream: StringStream, state: PineState): string | null {
    if (stream.eatSpace()) return null;

    if (stream.match("//")) {
      stream.skipToEnd();
      state.afterDot = false;
      return "comment";
    }

    const quote = stream.peek();
    if (isQuote(quote)) {
      stream.next();
      let escaped = false;
      while (!stream.eol()) {
        const next = stream.next();
        if (escaped) {
          escaped = false;
          continue;
        }
        if (next === "\\") {
          escaped = true;
          continue;
        }
        if (next === quote) break;
      }
      state.afterDot = false;
      return "string";
    }

    if (stream.match(/^(?:\d[\d_]*(?:\.\d[\d_]*)?|\.\d+)(?:[eE][+-]?\d+)?/)) {
      state.afterDot = false;
      return "number";
    }

    if (stream.match(/^[A-Za-z_][A-Za-z0-9_]*/)) {
      const word = stream.current();
      if (state.afterDot) {
        state.afterDot = false;
        return "propertyName";
      }
      if (PINE_KEYWORDS.has(word) && !stream.match(/^\s*\./, false)) {
        return "keyword";
      }
      if (PINE_BUILTINS.has(word)) return "atom";
      if (stream.match(/^\s*\(/, false)) return "pineFunction";
      if (stream.peek() === "." || PINE_NAMESPACES.has(word)) {
        return "pineNamespace";
      }
      return "variableName";
    }

    const operator = stream.match(/^(?::=|==|!=|>=|<=|=<|\*\*|[-+*/%<>=?:])/);
    if (operator) {
      state.afterDot = false;
      return "operator";
    }

    const punctuation = stream.match(/^[()[\]{},.;]/);
    if (punctuation) {
      state.afterDot = stream.current() === ".";
      return "punctuation";
    }

    stream.next();
    state.afterDot = false;
    return null;
  },
};

const pineLanguage = new LanguageSupport(StreamLanguage.define(pineParser));

const pineHighlightStyle = HighlightStyle.define([
  { tag: tags.comment, color: "#7b8499", fontStyle: "italic" },
  { tag: [tags.keyword, tags.controlKeyword], color: "#c792ea" },
  { tag: [tags.string, tags.special(tags.string)], color: "#a5d6a7" },
  { tag: [tags.number, tags.integer, tags.float], color: "#f78c6c" },
  {
    tag: [tags.bool, tags.atom, tags.constant(tags.variableName)],
    color: "#ffcb6b",
  },
  { tag: tags.function(tags.variableName), color: "#82aaff" },
  { tag: [tags.namespace, tags.standard(tags.variableName)], color: "#89ddff" },
  { tag: tags.propertyName, color: "#8fd3ff" },
  { tag: tags.operator, color: "#89ddff" },
  { tag: [tags.punctuation, tags.bracket], color: "#8b93a7" },
  { tag: tags.variableName, color: "#e6e9ef" },
  { tag: tags.meta, color: "#7b8499" },
  { tag: tags.invalid, color: "#ff6b81" },
]);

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
        pineLanguage,
        syntaxHighlighting(pineHighlightStyle),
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
