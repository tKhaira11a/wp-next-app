/*
 *  Copyright (C) 2026 Tarik Khairalla (khairalla-code)
 *   https://khairalla-code.com | https://github.com/tKhaira11a/wp-next-app-complete-.git
 *
 *  This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.
 *
 *  This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.
 *
 *  You should have received a copy of the GNU General Public License along with this program. If not, see <https://www.gnu.org/licenses/>.
 *
 */

import { print } from "graphql/language/printer";
import { notFound } from "next/navigation";
import { TemplateProps } from "@/types/content";
import {PageQuery} from "@/queries/general/PageQuery";
import React from "react";
import { Page } from "@/types/GraphQL API";
import { fetchPreviewableNode } from "@/utils/fetchPreviewableNode";
import { parseHtmlWithComponents } from '@/utils/ComponentFactory';
import {prepareHtmlContent} from "@/utils/ParsingHelper";

export default async function Nextpress({ node }: TemplateProps) {
    const page = await fetchPreviewableNode<Page["page"]>(print(PageQuery), "page", node);
    if (!page) {
        notFound();
    }
    const htmlWithPlaceholders = prepareHtmlContent(page.content ?? "");
    const content = await parseHtmlWithComponents(htmlWithPlaceholders);

    return (
        <div className={"mt-35"}>
            {content}
        </div>
    )
}

