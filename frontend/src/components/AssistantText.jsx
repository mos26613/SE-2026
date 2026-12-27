import Markdown from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import 'katex/dist/katex.min.css'
import '../lazyPages.css'

/**
 * An assistant reply, shown formatted (User Story 5.3.2, AB#44): Gemini answers in Markdown
 * (**bold**, lists, tables) and writes math in LaTeX ($x^2$ inline, $$...$$ as a block), which
 * KaTeX draws as real formulas.
 *
 * Safe by default: react-markdown never renders raw HTML from the text, and KaTeX runs with
 * trust off, so a reply can't inject scripts or links that run code.
 */
const remarkPlugins = [remarkGfm, remarkMath]
const rehypePlugins = [[rehypeKatex, { throwOnError: false, strict: false }]]

function Link({ href, children }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  )
}

export default function AssistantText({ text }) {
  return (
    <div className="assistant-text">
      <Markdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={{ a: Link }}>
        {text}
      </Markdown>
    </div>
  )
}
