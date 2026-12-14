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

"use client"

import { FormContext } from "@/components/ui/form-elements/ControlledInput";
import React from "react";
import { useState, useCallback } from 'react';
import {FormValues} from "@/types/content";
import {toast} from "sonner";

export type GenericFormProps = {
    cptId: string,
    /** Datenbank-ID des Formular-CPTs; der Server lädt daraus Empfänger und Vorlage. */
    formId: string,
    children: React.ReactNode[]
}

type FileAttachment = {
    content: string,
    contentType: string,
    filename: string
}

export function GenericForm({formId, children}: GenericFormProps): JSX.Element {
    const [formValues, setFormValues] = useState<FormValues>({});
    const [submitting, setSubmitting] = useState(false);
    const [files, setFiles] = useState<File[]>([]);
    const [encodetFiles, setEncodetFiles] = useState<FileAttachment[]>([]);

    const handleFileUpload = async (file: File[]) => {
        setFiles(file);

        let encodetAttachmentList = [];
        for (const singleFile of file) {
            const base64 = await fileToBase64(singleFile);
            let encodetAttachment = {
                content: base64,
                contentType: singleFile.type,
                filename: singleFile.name
            };
            encodetAttachmentList.push(encodetAttachment);
        }
        setEncodetFiles(prev => [...prev, ...encodetAttachmentList]);
    };

    const updateFormValue = useCallback((fieldId: string, value: any) => {
        setFormValues(prev => ({
            ...prev,
            [fieldId]: value
        }));
    }, []);

    const handleSubmit = useCallback(async (e: React.FormEvent) => {
        e.preventDefault();
        setSubmitting(true);
        try {
            const response = await fetch("/api/send-email", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ formId, formValues, attachment: encodetFiles }),
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok || !result.success) {
                throw new Error(result.message || response.statusText);
            }
            toast("Nachricht wurde gesendet", {
                description: new Date().toLocaleDateString("de-DE"),
            });
        } catch (error) {
            toast("Nachricht konnte nicht gesendet werden", {
                description: error instanceof Error ? error.message : undefined,
            });
        } finally {
            setSubmitting(false);
        }
    }, [formId, formValues, encodetFiles]);

    return (
        <FormContext.Provider value={{ formValues, updateFormValue, submitting, setSubmitting, handleFileUpload }}>
            <form onSubmit={handleSubmit}>
                {children}
            </form>
        </FormContext.Provider>
    );
}

function fileToBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(reader.error);
        reader.onload  = () => {
            const dataUrl = reader.result as string;   // "data:text/plain;base64,xxxx"
            resolve(dataUrl.split(',')[1]);            // nur der Base64-Teil
        };
        reader.readAsDataURL(file);
    });
}