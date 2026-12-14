import { print } from "graphql/language/printer";

import { ContentNode, LoginPayload } from "@/gql/graphql";
import { fetchGraphQL } from "@/utils/fetchGraphQL";
import { NextResponse } from "next/server";
import gql from "graphql-tag";
import {draftMode} from "next/headers";
import { PREVIEW_COOKIE, previewCookieOptions, secretsMatch } from "@/lib/preview/security";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const secret = searchParams.get("secret");
  const id = searchParams.get("id");

  if (!secretsMatch(secret, process.env.HEADLESS_SECRET) || !id || !/^\d+$/.test(id)) {
    return new Response("Invalid token", { status: 401 });
  }

  // Zugangsdaten als Variablen, nie in den Query-Text interpolieren.
  const mutation = gql`
  mutation LoginUser($username: String!, $password: String!) {
    login( input: {
      clientMutationId: "preview",
      username: $username,
      password: $password
    } ) {
      authToken
      user {
        id
        name
      }
    }
  }
`;

  const { login } = await fetchGraphQL<{ login: LoginPayload }>(
    print(mutation),
    { username: process.env.WP_USER, password: process.env.WP_APP_PASS },
  );

  const authToken = login.authToken;
  (await draftMode()).enable();
  const query = gql`
    query GetContentNode($id: ID!) {
      contentNode(id: $id, idType: DATABASE_ID) {
        uri
        status
        databaseId
      }
    }
  `;

  const { contentNode } = await fetchGraphQL<{ contentNode: ContentNode }>(
    print(query),
    {
      id,
    },
    { Authorization: `Bearer ${authToken}` },
  );

  if (!contentNode) {
    return new Response("Invalid id", { status: 401 });
  }

  const response = NextResponse.redirect(
    `${process.env.NEXT_PUBLIC_BASE_URL}${
      contentNode.status === "draft"
        ? `/preview/${contentNode.databaseId}`
        : contentNode.uri
    }`,
  );

  if (authToken) {
    response.cookies.set(PREVIEW_COOKIE, authToken, previewCookieOptions(process.env.NEXT_PUBLIC_BASE_URL));
  }

  return response;
}
