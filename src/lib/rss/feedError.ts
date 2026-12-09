export type FeedIssue = 'empty' | 'temporary' | 'unsupported' | 'unavailable'

export class FeedReadError extends Error {
  readonly issue: FeedIssue

  constructor(issue: FeedIssue, message: string) {
    super(message)
    this.name = 'FeedReadError'
    this.issue = issue
  }
}

export function feedIssueForStatus(status: number): FeedIssue {
  if ([401, 403, 404, 410].includes(status)) return 'unavailable'
  return 'temporary'
}
