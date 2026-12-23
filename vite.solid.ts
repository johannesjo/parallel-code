import solid, { type Options } from 'vite-plugin-solid';

type BabelOptions = Exclude<NonNullable<Options['babel']>, (...args: never[]) => unknown>;
type BabelPlugin = Extract<NonNullable<BabelOptions['plugins']>[number], { visitor: object }>;

/**
 * Keeps styles with a spread in the order they are written.
 *
 * Solid writes the fixed values of `style={{ ...base, color: 'red' }}` into the element's
 * HTML and sets the rest from script, so a `color` in `base` wins. And in
 * `style={{ gap: '8px', ...(open() ? wide : {}) }}` the gap is gone for good once `wide`
 * has replaced it. Values in a spread of their own stay where they are.
 */
const keepStyleOrder: BabelPlugin = {
  visitor: {
    // Ahead of Solid, which compiles a tree of elements when it reaches the outermost one.
    Program(program) {
      program.traverse({
        JSXAttribute({ node }) {
          if (node.name.name !== 'style' || node.value?.type !== 'JSXExpressionContainer') return;
          const style = node.value.expression;
          if (style.type !== 'ObjectExpression') return;
          if (!style.properties.some(({ type }) => type === 'SpreadElement')) return;
          style.properties = style.properties.map((property) =>
            property.type === 'SpreadElement'
              ? property
              : {
                  type: 'SpreadElement',
                  argument: { type: 'ObjectExpression', properties: [property] },
                },
          );
        },
      });
    },
  },
};

/** Solid for every build and test of this repository. */
export function solidPlugin(options: Omit<Partial<Options>, 'babel'> = {}) {
  return solid({ ...options, babel: { plugins: [keepStyleOrder] } });
}
