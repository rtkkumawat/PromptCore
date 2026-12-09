export const typeDefs = `#graphql
  type Conversation {
    id: ID!
    title: String!
    systemPrompt: String
    createdAt: String!
    updatedAt: String!
  }

  type Message {
    id: ID!
    conversationId: ID!
    role: String!
    content: String!
    promptTokens: Int!
    completionTokens: Int!
    totalTokens: Int!
    costUsd: String!
    createdAt: String!
  }

  type Usage {
    assistantMessages: Int!
    promptTokens: Int!
    completionTokens: Int!
    totalTokens: Int!
    costUsd: String!
  }

  type ChatResult {
    conversationId: ID!
    message: Message!
    usage: Usage!
  }

  type SummaryResult {
    summary: String!
    keyPoints: [String!]!
    tone: String!
  }

  type ExtractionResult {
    people: [String!]!
    organizations: [String!]!
    locations: [String!]!
    keyFacts: [String!]!
    dates: [String!]!
  }

  scalar JSON

  type RAGChunk {
    id: ID!
    documentId: ID!
    chunkIndex: Int!
    content: String!
    metadata: JSON!
    similarity: Float!
  }

  type RAGIngestResult {
    documentId: ID!
    chunkCount: Int!
  }

  type Query {
    conversation(id: ID!): Conversation
    conversations(limit: Int = 50, offset: Int = 0): [Conversation!]!
    messages(conversationId: ID!, limit: Int = 100): [Message!]!
    usage(conversationId: ID): Usage!
    searchChunks(query: String!, limit: Int = 5, embeddingModel: String): [RAGChunk!]!
  }

  input FewShotExample {
    role: String!
    content: String!
  }

  type Mutation {
    createConversation(title: String, systemPrompt: String): Conversation!
    deleteConversation(id: ID!): Boolean!
    sendMessage(conversationId: ID, message: String!, model: String, fewShot: [FewShotExample!], formatJson: String, ragLimit: Int = 0, embeddingModel: String): ChatResult!
    summarize(text: String!, model: String): SummaryResult!
    extract(text: String!, model: String): ExtractionResult!
    ingestDocument(documentId: ID!, text: String!, title: String, source: String, metadata: JSON, chunkSize: Int, overlap: Int, embeddingModel: String): RAGIngestResult!
  }
`;
