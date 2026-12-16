export interface RuntimeSecurityPort {
  restrictFileToCurrentUser(filePath: string): Promise<void>;
  restrictNamedPipeToCurrentUser(pipeName: string): Promise<void>;
}
