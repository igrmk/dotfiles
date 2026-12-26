import type { ClientModule, JsonValue } from 'claude-code'

// The frames of the spinner, a gap going round the four middle dots of a braille cell,
// which sit level with the brackets around them, and how often it moves on
const SPINS = [...'⠴⠦⠖⠲']
const SPIN_MS = 120

// Draw the dot of an answer Claude owes, spinning in the warning color of the box around it,
// starting the timer once, on the first call, as every later one comes with a frame set
const Spinner: ClientModule<JsonValue, number> = (_, surface) => {
  const { Text } = surface.elements
  if (surface.state === undefined) {
    surface.every(SPIN_MS, () => surface.setState(((surface.state ?? 0) + 1) % SPINS.length))
    surface.setState(0)
  }
  return <Text color="warning">{SPINS[surface.state ?? 0]}</Text>
}

export default Spinner
