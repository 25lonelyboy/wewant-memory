export interface GitPort {
  resolveHead(repoDir: string): Promise<string>;
}
