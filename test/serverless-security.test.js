import test from "node:test";
import assert from "node:assert/strict";
import {
  issueSession,
  getOwnerId,
  assertMutationAllowed,
} from "../src/serverless/security.js";

test("a sessão é HttpOnly e permite derivar o proprietário sem revelar o segredo", () => {
  const session = issueSession({ secure: true });
  assert.match(session.cookie, /^__Host-treze-session=/);
  assert.match(session.cookie, /; Path=\/; HttpOnly; SameSite=Lax; Secure/);
  const owner = getOwnerId(
    { cookies: [session.cookie.split(";")[0]] },
    { secure: true },
  );
  assert.match(owner, /^[a-f0-9]{64}$/);
  assert.notEqual(owner, session.cookie.split("=")[1].split(";")[0]);
  assert.throws(() => getOwnerId({ cookies: [] }), { statusCode: 401 });
});

test("escritas exigem origem exata e não confiam no Host enviado pelo visitante", () => {
  const event = {
    headers: {
      origin: "https://loja.example",
      "content-type": "application/json",
      host: "loja.example",
    },
  };
  assert.doesNotThrow(() =>
    assertMutationAllowed(event, { allowedOrigins: ["https://loja.example"] }),
  );
  assert.throws(
    () =>
      assertMutationAllowed(event, {
        allowedOrigins: ["https://outra.example"],
      }),
    { statusCode: 403 },
  );
  assert.throws(() => assertMutationAllowed(event), { statusCode: 403 });
  assert.throws(
    () =>
      assertMutationAllowed({
        headers: { ...event.headers, "x-treze-viewer-host": "loja.example" },
      }),
    { statusCode: 403 },
  );
});

test("cookies duplicados ou malformados e tipos simples de formulário são rejeitados", () => {
  const session = issueSession({ secure: false });
  const cookie = session.cookie.split(";")[0];
  assert.equal(getOwnerId({ cookies: [cookie] }, { secure: false }).length, 64);
  for (const cookies of [["treze-session=invalid"], [cookie, cookie]]) {
    assert.throws(() => getOwnerId({ cookies }, { secure: false }), {
      statusCode: 401,
    });
  }
  assert.throws(
    () =>
      assertMutationAllowed(
        {
          headers: {
            origin: "https://loja.example",
            "content-type": "text/plain",
          },
        },
        { allowedOrigins: ["https://loja.example"] },
      ),
    { statusCode: 415 },
  );
});
