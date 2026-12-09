export function createKeywordPushHandler(options: {
  readFeed: (url: string) => Promise<{ body: string; url: string }>
}): (request: Request) => Promise<Response>
