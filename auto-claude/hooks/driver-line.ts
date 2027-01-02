import { issuesOf } from './agent'

const REPAIRS = /^(?:The cause of (?:PR #\d+|branch \S+)'s failure \(|The cause of the failed deploy is found and fixed on this branch\b|Carry PR #(?:\d+|\?)'s work onto this branch and make it pass \(|Make (?:PR #\d+|branch \S+) \(")/
const EVENTS = /^\[ci:\d+\] The ".*" workflow passes on \S+ again: run \d+ failed at |^\[gh#(\d+)\] .*: what GitHub issue #\1 asks is resolved on this branch\b/
const LINEAR = /: (?:what Linear [A-Z][A-Z0-9]{0,9}-\d+ asks(?: \(delegated to auto-claude(?: again)?\))? is resolved on this branch\b|the comments and changes on [A-Z][A-Z0-9]{0,9}-\d+ since .+ are handled on this branch\b)/
const SESSION = /^(?:\[[A-Z][A-Z0-9]{0,9}-\d+\]\s*)+what the person asked in the Linear session is done:(?: |$)/

const TAGS = /^(?:\[[A-Z][A-Z0-9]{0,9}-\d+\]\s*)+/
export const untaggedCondition = (condition: string): string => condition.replace(TAGS, '')

export const repairLine = (condition: string): boolean => REPAIRS.test(untaggedCondition(condition))

export function driverLine(condition: string): boolean {
  return repairLine(condition) || EVENTS.test(condition) || SESSION.test(condition) || (issuesOf(condition).length > 0 && LINEAR.test(condition))
}

export const inLine = (text: string): string => text.replace(/<!--|-->/g, ' ').replace(/(^|\s):{2,}(?=\s|$)|:{2,}(?=\s*(?:check|base|pr|after|alive|progress|within|every):)/gi, '$1:').replace(/\s+/g, ' ').trim()
