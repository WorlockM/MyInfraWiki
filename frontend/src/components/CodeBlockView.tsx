import React, { useState, useRef, useEffect } from 'react';
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer } from '@tiptap/react';
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight';
import { createLowlight, all } from 'lowlight';
import { Check, Copy } from 'lucide-react';

const lowlight = createLowlight(all);

// ─── Mermaid diagram renderer ─────────────────────────────────────────────────

type MermaidTheme = 'dark' | 'default';
type Mermaid = typeof import('mermaid').default;

function getMermaidTheme(): MermaidTheme {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'default';
}

// Mermaid is large, so it is only loaded once a page contains a diagram
let mermaidPromise: Promise<Mermaid> | null = null;
function loadMermaid(): Promise<Mermaid> {
  mermaidPromise ??= import('mermaid').then((m) => m.default);
  return mermaidPromise;
}

let renderCounter = 0;
let renderQueue: Promise<unknown> = Promise.resolve();

// Render one diagram to SVG. Mermaid's theme is global configuration, so
// renders are queued: concurrent diagrams must not pick up each other's theme.
// 'strict' sanitizes the generated SVG, which is injected into the page via
// dangerouslySetInnerHTML below.
function renderMermaid(code: string, theme: MermaidTheme): Promise<string> {
  const run = async () => {
    const mermaid = await loadMermaid();
    const id = `mermaid-${++renderCounter}`;
    mermaid.initialize({ startOnLoad: false, theme, securityLevel: 'strict' });
    try {
      return (await mermaid.render(id, code)).svg;
    } finally {
      // Mermaid can leave scratch/error elements in the DOM
      document.getElementById(id)?.remove();
      document.getElementById(`d${id}`)?.remove();
    }
  };
  const result = renderQueue.then(run, run);
  renderQueue = result.catch(() => undefined);
  return result;
}

function MermaidDiagram({ code }: { code: string }) {
  const [svg, setSvg] = useState('');
  // In dark mode a light-theme copy is rendered as well, shown only in print
  const [printSvg, setPrintSvg] = useState('');
  const [error, setError] = useState('');
  const [theme, setTheme] = useState(getMermaidTheme);

  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(getMermaidTheme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const source = code.trim();
    if (!source) return;
    let cancelled = false;
    setError('');

    Promise.all([renderMermaid(source, theme), theme === 'dark' ? renderMermaid(source, 'default') : ''])
      .then(([screen, print]) => {
        if (cancelled) return;
        setSvg(screen);
        setPrintSvg(print);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(String(err instanceof Error ? err.message : err).split('\n')[0]);
      });

    return () => {
      cancelled = true;
    };
  }, [code, theme]);

  if (error) return (
    <div className="mermaid-error">
      <strong>Diagram error:</strong> {error}
    </div>
  );
  if (!svg) return null;
  return (
    <>
      <div
        className={`mermaid-diagram${printSvg ? ' mermaid-diagram--screen' : ''}`}
        dangerouslySetInnerHTML={{ __html: svg }}
      />
      {printSvg && <div className="mermaid-diagram mermaid-diagram--print" dangerouslySetInnerHTML={{ __html: printSvg }} />}
    </>
  );
}

const LANGUAGES = [
  { value: '',           label: 'Auto' },
  { value: 'bash',       label: 'Bash / Shell' },
  { value: 'powershell', label: 'PowerShell' },
  { value: 'python',     label: 'Python' },
  { value: 'javascript', label: 'JavaScript' },
  { value: 'typescript', label: 'TypeScript' },
  { value: 'json',       label: 'JSON' },
  { value: 'yaml',       label: 'YAML' },
  { value: 'toml',       label: 'TOML' },
  { value: 'ini',        label: 'INI' },
  { value: 'dockerfile', label: 'Dockerfile' },
  { value: 'nginx',      label: 'Nginx' },
  { value: 'sql',        label: 'SQL' },
  { value: 'xml',        label: 'XML' },
  { value: 'html',       label: 'HTML' },
  { value: 'css',        label: 'CSS' },
  { value: 'go',         label: 'Go' },
  { value: 'rust',       label: 'Rust' },
  { value: 'java',       label: 'Java' },
  { value: 'csharp',     label: 'C#' },
  { value: 'cpp',        label: 'C++' },
  { value: 'php',        label: 'PHP' },
  { value: 'ruby',       label: 'Ruby' },
  { value: 'swift',      label: 'Swift' },
  { value: 'kotlin',     label: 'Kotlin' },
  { value: 'markdown',   label: 'Markdown' },
  { value: 'plaintext',  label: 'Plain text' },
  { value: 'mermaid',    label: 'Mermaid diagram' },
];

interface CodeBlockProps {
  node: { attrs: { language?: string }; textContent: string };
  updateAttributes: (attrs: Record<string, unknown>) => void;
  extension: { options: { editable?: boolean } };
  editor: { isEditable: boolean; on: (event: string, cb: () => void) => void; off: (event: string, cb: () => void) => void };
}

function CodeBlockComponent({ node, updateAttributes, editor }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const [isEditable, setIsEditable] = useState(editor.isEditable);
  const [lineCount, setLineCount] = useState(() =>
    Math.max(1, (node.textContent ?? '').split('\n').length)
  );
  const buttonRef = useRef<HTMLButtonElement>(null);
  const preRef = useRef<HTMLPreElement>(null);
  const nodeRef = useRef(node);
  nodeRef.current = node;

  // Track editable state via the ProseMirror contenteditable attribute,
  // which TipTap always updates even when emitUpdate is suppressed.
  useEffect(() => {
    const proseMirror = document.querySelector('.ProseMirror');
    if (!proseMirror) return;
    const observer = new MutationObserver(() => {
      setIsEditable(proseMirror.getAttribute('contenteditable') === 'true');
    });
    observer.observe(proseMirror, { attributes: true, attributeFilter: ['contenteditable'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const pre = preRef.current;
    if (!pre) return;

    const getCount = () => {
      const codeEl = pre.querySelector('code:not(.code-line-numbers)');
      const text = codeEl?.textContent ?? '';
      return Math.max(1, text.split('\n').length);
    };

    setLineCount(getCount());

    const observer = new MutationObserver(() => setLineCount(getCount()));
    observer.observe(pre, { characterData: true, subtree: true, childList: true });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const btn = buttonRef.current;
    if (!btn) return;

    const handler = (e: MouseEvent) => {
      e.stopPropagation();
      const text = nodeRef.current.textContent ?? '';

      const fallback = () => {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      };

      if (navigator.clipboard) {
        navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        }).catch(fallback);
      } else {
        fallback();
      }
    };

    btn.addEventListener('click', handler);
    return () => btn.removeEventListener('click', handler);
  }, []);

  const currentLang = node.attrs.language ?? '';

  // In read mode, render Mermaid diagrams instead of code
  if (currentLang === 'mermaid' && !isEditable) {
    return (
      <NodeViewWrapper className="code-block-wrapper">
        <MermaidDiagram code={node.textContent} />
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper className="code-block-wrapper">
      {isEditable && (
        <div className="code-block-header" contentEditable={false}>
          <select
            className="code-block-lang-select"
            value={currentLang}
            onChange={(e) => updateAttributes({ language: e.target.value || null })}
          >
            {LANGUAGES.map((lang) => (
              <option key={lang.value} value={lang.value}>
                {lang.label}
              </option>
            ))}
          </select>
        </div>
      )}
      <button
        ref={buttonRef}
        className={`code-copy-btn ${copied ? 'code-copy-btn--copied' : ''}`}
        title="Copy code"
        aria-label="Copy code"
        contentEditable={false}
      >
        {copied ? <Check size={13} /> : <Copy size={13} />}
        {copied ? 'Copied!' : 'Copy'}
      </button>
      <pre ref={preRef}>
        <code className="code-line-numbers" contentEditable={false}>
          {Array.from({ length: lineCount }, (_, i) => (
            <span key={i}>{i + 1}</span>
          ))}
        </code>
        <NodeViewContent as="code" />
      </pre>
    </NodeViewWrapper>
  );
}

export const CodeBlockWithCopy = CodeBlockLowlight.extend({
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockComponent as any);
  },
}).configure({ lowlight });
