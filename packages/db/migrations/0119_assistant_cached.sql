-- The input tokens a provider read from its prompt cache, added up per conversation and in the
-- month's counter (#463), beside the tokens sent that they are part of. Null while no step has
-- reported a cached figure: a provider that does not report one shows none, not 0.
alter table assistant_conversation add column cached_tokens bigint check (cached_tokens >= 0);
alter table assistant_usage add column cached_tokens bigint check (cached_tokens >= 0);

-- A conversation's messages are kept with it, so its figure is filled from them. The month's
-- counter outlives deleted conversations and is counted from here on.
update assistant_conversation c set cached_tokens = m.cached
  from (select conversation_id, sum(cached_tokens) as cached from assistant_message
        where cached_tokens is not null group by conversation_id) m
  where m.conversation_id = c.id;
