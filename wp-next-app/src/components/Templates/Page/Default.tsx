import { print } from "graphql/language/printer";
import { notFound } from "next/navigation";
import { PageQuery } from "@/queries/general/PageQuery";
import {TemplateProps} from "@/types/content";
import {Page} from "@/types/GraphQL API";
import { fetchPreviewableNode } from "@/utils/fetchPreviewableNode";

export default async function Default({ node }: TemplateProps) {
    const page = await fetchPreviewableNode<Page["page"]>(print(PageQuery), "page", node);
    if (!page) {
        notFound();
    }

    return (
        <div className={"mt-35"}>
            <h1 style={{textAlign: "center", fontSize: "2rem"}}>Default Template! No Next.js Rendering!</h1>
            <div dangerouslySetInnerHTML={{ __html: page.content || " " }} />
        </div>
    )
}