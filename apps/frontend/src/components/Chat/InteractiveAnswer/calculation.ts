// A small arithmetic grammar. References are resolved as numbers, never
// substituted back into the expression as source code.
export function calculate(expression: string, read: (name: string) => string | number): number {
  let index = 0;
  let operands = 0;
  const source = expression.trim();
  const literal = /(?:\d+(?:\.\d*)?|\.\d+)|\{[A-Za-z][A-Za-z0-9_]{0,39}\}/y;

  function peek() {
    while (index < source.length && /\s/.test(source[index])) index++;
    return source[index];
  }

  function operand(): number {
    if (++operands > 128) throw new Error('Expression too long');

    const sign = peek();
    if (sign === '-' || sign === '+') {
      index++;
      const value = operand();
      return sign === '-' ? -value : value;
    }

    if (sign === '(') {
      index++;
      const value = sum();
      if (peek() !== ')') throw new Error('Missing parenthesis');
      index++;
      return value;
    }

    literal.lastIndex = index;
    const token = literal.exec(source)?.[0];
    if (!token) throw new Error('Missing operand');
    index = literal.lastIndex;
    if (token[0] !== '{') return Number(token);

    const resolved = read(token.slice(1, -1));
    if (typeof resolved === 'number') return resolved;
    const data = resolved.trim();
    if (data === 'true') return 1;
    if (data === 'false') return 0;
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(data)) throw new Error('Expected a number');
    return Number(data);
  }

  function product(): number {
    let value = operand();
    for (let op = peek(); op === '*' || op === '/'; op = peek()) {
      index++;
      const next = operand();
      value = op === '*' ? value * next : value / next;
    }
    return value;
  }

  function sum(): number {
    let value = product();
    for (let op = peek(); op === '+' || op === '-'; op = peek()) {
      index++;
      const next = product();
      value = op === '+' ? value + next : value - next;
    }
    return value;
  }

  const value = sum();
  if (index !== source.length || !Number.isFinite(value)) throw new Error('Invalid calculation');
  return value;
}
