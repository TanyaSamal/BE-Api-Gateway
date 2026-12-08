export class CreateTaskCommand {
  constructor(
    public readonly title: string,
    public readonly description: string,
    public readonly authorId: string,
    public readonly metadata: Record<string, unknown> = {},
  ) {}
}
