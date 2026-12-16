export function boom(): never {
  const x: number = 1;
  throw new Error('sm-test-boom');
}
boom();
