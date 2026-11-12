import { expect, it } from 'vitest'
import { ADMIN_PAGE } from './admin-page'

// The page's script lives in a template string, where a single backslash
// escape (\n, \s) silently changes the JavaScript the browser gets.
it('ships an admin script that parses', () => {
  const script = /<script>([\s\S]*)<\/script>/.exec(ADMIN_PAGE)![1]!
  expect(() => new Function(script)).not.toThrow()
})
