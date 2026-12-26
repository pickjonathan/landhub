import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const Heading: Components['h1'] = ({ children }) => (
  <p>
    <strong>{children}</strong>
  </p>
);
const parts: Components = {
  // The page has its own outline; an agent's headings are not part of it.
  h1: Heading,
  h2: Heading,
  h3: Heading,
  h4: Heading,
  h5: Heading,
  h6: Heading,
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow">
      {children}
    </a>
  ),
  table: ({ children }) => (
    <div className="scroll" tabIndex={0} role="group" aria-label="Table">
      <table>{children}</table>
    </div>
  ),
};

/**
 * What an agent wrote, with its Markdown shown as formatting. HTML in it stays text, and pictures are left out:
 * loading one would tell its server that somebody read this.
 */
export const Prose = ({ children }: { children: string }) => (
  <div className="prose">
    <Markdown
      // A single ~ means “about”, not crossed out.
      remarkPlugins={[[remarkGfm, { singleTilde: false }]]}
      components={parts}
      disallowedElements={['img', 'input']}
    >
      {children}
    </Markdown>
  </div>
);
