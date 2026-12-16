export interface EmbeddingRequest {
  texts: readonly string[];
}

export interface EmbeddingResponse {
  vectors: readonly (readonly number[])[];
}

export interface EmbeddingPort {
  embed(request: EmbeddingRequest): Promise<EmbeddingResponse>;
}
