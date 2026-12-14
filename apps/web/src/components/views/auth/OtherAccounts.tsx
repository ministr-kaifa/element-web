/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useEffect, useState } from "react";
import { Button } from "@vector-im/compound-web";
import { Flex } from "@element-hq/web-shared-components";
import { UserProfileIcon } from "@vector-im/compound-design-tokens/assets/web/icons";

import { accountProfiles, switchAccount } from "../../../utils/accountProfiles";

/** Make an unfinished login, an expired session or a duplicate tab escapable without signing out. */
export function OtherAccounts(): JSX.Element | null {
    const profiles = accountProfiles();
    const [accounts, setAccounts] = useState(() => profiles?.others() ?? []);
    useEffect(() => {
        if (!profiles) return;
        const refresh = (event: StorageEvent): void => {
            if (event.key === null || event.key.endsWith("mx_user_id")) setAccounts(profiles.others());
        };
        window.addEventListener("storage", refresh);
        return () => window.removeEventListener("storage", refresh);
    }, [profiles]);

    if (!accounts.length) return null;
    return (
        <Flex direction="column" gap="var(--cpd-space-1x)" className="mx_OtherAccounts">
            {accounts.map(({ id, userId }) => (
                <Button
                    key={id}
                    type="button"
                    kind="tertiary"
                    size="md"
                    Icon={UserProfileIcon}
                    onClick={() => switchAccount(id)}
                    title={userId}
                >
                    <span>{userId}</span>
                </Button>
            ))}
        </Flex>
    );
}
