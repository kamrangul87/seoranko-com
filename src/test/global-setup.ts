import { assertTestEnvironmentSafe } from './prod-guard'

export default function setup(): void {
  assertTestEnvironmentSafe(process.env)
}
