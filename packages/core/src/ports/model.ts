export interface ModelRequest {
  prompt: string;
}

export interface ModelResponse {
  text: string;
}

export interface ModelPort {
  generateText(request: ModelRequest): Promise<ModelResponse>;
}
