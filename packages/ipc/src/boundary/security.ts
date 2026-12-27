export interface BoundarySecurityPort {
  restrictFileToCurrentUser(filePath: string): Promise<void>;
  restrictNamedPipeToCurrentUser(pipeName: string): Promise<void>;
}
