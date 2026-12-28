export const HISTORY_MESSAGES = 12;
export const CONVERSATION_TTL_SECONDS = 24 * 60 * 60;

const seconds = (now) => Math.floor(now().getTime() / 1000);

export function createConversationStore({
  client,
  commands: { GetCommand, PutCommand },
  tableName,
  now = () => new Date(),
}) {
  return {
    async load(id, ownerId) {
      const { Item } = await client.send(
        new GetCommand({
          TableName: tableName,
          Key: { id },
          ConsistentRead: true,
        }),
      );
      if (!Item || Item.ownerId !== ownerId || Item.expiresAt <= seconds(now))
        return null;
      return Item.messages;
    },
    async save(id, ownerId, messages) {
      await client.send(
        new PutCommand({
          TableName: tableName,
          Item: {
            id,
            ownerId,
            messages: messages.slice(-HISTORY_MESSAGES),
            expiresAt: seconds(now) + CONVERSATION_TTL_SECONDS,
          },
        }),
      );
    },
  };
}
