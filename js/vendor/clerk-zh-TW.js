/*! Sign-in texts from @clerk/localizations 4.30.0 (zh-TW), MIT License, (c) Clerk, Inc. Only the parts this app shows. */
export default {
    locale: 'zh-TW',
    backButton: '返回',
    badge__default: '預設',
    dividerText: '或者',
    footerActionLink__useAnotherMethod: '使用另一種方法',
    formButtonPrimary: '繼續',
    formButtonPrimary__verify: '驗證',
    formFieldAction__forgotPassword: '忘記密碼？',
    formFieldAction__hidePassword: '隱藏密碼',
    formFieldAction__showPassword: '顯示密碼',
    formFieldError__matchingPasswords: '密碼匹配。',
    formFieldError__notMatchingPasswords: '密碼不匹配。',
    formFieldError__verificationLinkExpired: '驗證連結已過期，請請求新的連結。',
    formFieldHintText__optional: '選填',
    formFieldInputPlaceholder__backupCode: '輸入備用碼',
    formFieldInputPlaceholder__emailAddress: '輸入您的電子郵件地址',
    formFieldInputPlaceholder__emailAddress_username: '輸入電子郵件地址或使用者名稱',
    formFieldInputPlaceholder__emailAddresses: '輸入或貼上一個或多個電子郵件地址，以空格或逗號分隔',
    formFieldInputPlaceholder__firstName: '名字',
    formFieldInputPlaceholder__lastName: '姓氏',
    formFieldInputPlaceholder__password: '輸入您的密碼',
    formFieldInputPlaceholder__phoneNumber: '輸入您的電話號碼',
    formFieldInput__emailAddress_format: '範例格式：name@example.com',
    formFieldLabel__backupCode: '備用碼',
    formFieldLabel__confirmPassword: '確認密碼',
    formFieldLabel__currentPassword: '目前密碼',
    formFieldLabel__emailAddress: '電子郵件地址',
    formFieldLabel__emailAddress_username: '電子郵件地址或使用者名稱',
    formFieldLabel__emailAddresses: '電子郵件地址',
    formFieldLabel__firstName: '名字',
    formFieldLabel__lastName: '姓氏',
    formFieldLabel__newPassword: '新密碼',
    formFieldLabel__passkeyName: '金鑰名稱',
    formFieldLabel__password: '密碼',
    formFieldLabel__phoneNumber: '電話號碼',
    formFieldLabel__signOutOfOtherSessions: '登出所有其他裝置',
    formFieldLabel__username: '使用者名稱',
    lastAuthenticationStrategy: '上次使用',
    signIn: {
        accountSwitcher: {
            action__addAccount: '新增帳戶',
            action__signOutAll: '登出所有帳戶',
            subtitle: '選擇您想要繼續使用的帳戶。',
            title: '選擇一個帳戶'
        },
        alternativeMethods: {
            actionLink: '取得協助',
            actionText: '沒有以上任何一種方式嗎？',
            blockButton__backupCode: '使用備用碼',
            blockButton__emailCode: '傳送驗證碼至 {{identifier}}',
            blockButton__emailLink: '傳送電子郵件連結至 {{identifier}}',
            blockButton__passkey: '使用您的金鑰',
            blockButton__password: '使用您的密碼登入',
            blockButton__phoneCode: '傳送簡訊代碼至 {{identifier}}',
            blockButton__totp: '使用您的驗證器應用程式',
            getHelp: {
                blockButton__emailSupport: '電子郵件支援',
                content: '如果您登入帳戶時遇到問題，請傳送電子郵件給我們，我們將盡快協助您恢復存取權限。',
                title: '取得協助'
            },
            subtitle: '遇到問題？您可以使用下列任一方法登入。',
            title: '使用其他方式'
        },
        alternativePhoneCodeProvider: {
            formTitle: '驗證碼',
            resendButton: '沒收到代碼？重新傳送',
            subtitle: '以繼續前往 {{applicationName}}',
            title: '檢查您的 {{provider}}'
        },
        backupCodeMfa: {
            subtitle: '以繼續前往 {{applicationName}}',
            title: '輸入備用碼'
        },
        emailCode: {
            formTitle: '驗證碼',
            resendButton: '重新傳送驗證碼',
            subtitle: '以繼續前往 {{applicationName}}',
            title: '檢查您的電子郵件'
        },
        emailCodeMfa: {
            formTitle: '檢查您的電子郵件',
            resendButton: '沒收到驗證碼？重新傳送',
            subtitle: '以繼續前往 {{applicationName}}',
            title: '檢查您的電子郵件'
        },
        emailLink: {
            clientMismatch: {
                subtitle: '請回到原本登入時使用的裝置與瀏覽器，點開驗證連結以繼續登入',
                title: '驗證連結無效於此裝置'
            },
            expired: {
                subtitle: '返回原先的分頁以繼續。',
                title: '此驗證連結已過期'
            },
            failed: {
                subtitle: '返回原先的分頁以繼續。',
                title: '此驗證連結無效'
            },
            formSubtitle: '使用傳送至您電子郵件的驗證連結',
            formTitle: '驗證連結',
            loading: {
                subtitle: '即將為您重新導向',
                title: '正在登入…'
            },
            resendButton: '重新傳送連結',
            subtitle: '以繼續前往 {{applicationName}}',
            title: '檢查您的電子郵件',
            unusedTab: {
                title: '您可以關閉此分頁'
            },
            verified: {
                subtitle: '即將為您重新導向',
                title: '成功登入'
            },
            verifiedSwitchTab: {
                subtitle: '返回原先的分頁以繼續',
                subtitleNewTab: '返回新開啟的分頁以繼續',
                titleNewTab: '已在其他分頁登入'
            }
        },
        emailLinkMfa: {
            formSubtitle: '使用發送到您電子郵件的驗證連結',
            resendButton: '沒有收到連結？重新發送',
            subtitle: '繼續使用 {{applicationName}}',
            title: '查看您的電子郵件'
        },
        enterpriseConnections: {
            subtitle: '請選擇您想要繼續使用的企業帳戶。',
            title: '選擇一個企業帳戶'
        },
        forgotPassword: {
            formTitle: '重設密碼代碼',
            resendButton: '重新傳送代碼',
            subtitle: '以重設您的密碼',
            subtitle_email: '首先，請輸入傳送至您電子郵件的代碼',
            subtitle_phone: '首先，請輸入傳送至您手機的代碼',
            title: '重設密碼'
        },
        forgotPasswordAlternativeMethods: {
            blockButton__resetPassword: '重設密碼',
            label__alternativeMethods: '或者，使用其他方式登入。',
            title: '忘記密碼？'
        },
        newDeviceVerificationNotice: '您正在從新裝置登入。我們需要驗證以保護您的帳戶安全。',
        noAvailableMethods: {
            message: '無法繼續登入。沒有可用的驗證方式。',
            subtitle: '發生錯誤',
            title: '無法登入'
        },
        passkey: {
            subtitle: '使用您的金鑰確認您的身分。您的裝置可能會要求您的指紋、臉部或螢幕鎖。',
            title: '使用您的金鑰'
        },
        password: {
            actionLink: '使用其他方式',
            subtitle: '以繼續前往 {{applicationName}}',
            title: '輸入您的密碼'
        },
        passwordCompromised: {
            title: '密碼可能已遭外洩'
        },
        passwordPwned: {
            title: '密碼可能已遭外洩'
        },
        passwordUntrusted: {
            title: '密碼不受信任'
        },
        phoneCode: {
            formTitle: '驗證碼',
            resendButton: '重新傳送驗證碼',
            subtitle: '以繼續前往 {{applicationName}}',
            title: '檢查手機簡訊'
        },
        phoneCodeMfa: {
            formTitle: '驗證碼',
            resendButton: '重新傳送驗證碼',
            subtitle: '請輸入已寄至您手機的驗證碼以繼續',
            title: '檢查手機簡訊'
        },
        resetPassword: {
            formButtonPrimary: '重設密碼',
            requiredMessage: '基於安全考量，您必須重設密碼。',
            successMessage: '您的密碼已成功變更。正在為您登入，請稍候。',
            title: '重設密碼'
        },
        resetPasswordMfa: {
            detailsLabel: '我們需要驗證您的身份才能重設您的密碼。'
        },
        start: {
            actionLink: '註冊',
            actionLink__join_waitlist: '加入等候名單',
            actionLink__use_email: '使用電子郵件',
            actionLink__use_email_username: '使用電子郵件或使用者名稱',
            actionLink__use_passkey: '使用金鑰',
            actionLink__use_phone: '使用電話號碼',
            actionLink__use_username: '使用使用者名稱',
            actionText: '還沒有帳戶嗎？',
            actionText__join_waitlist: '想要早期存取？',
            alternativePhoneCodeProvider: {
                actionLink: '使用其他方式',
                label: '{{provider}} 電話號碼',
                subtitle: '請輸入您的電話號碼以取得 {{provider}} 的驗證碼。',
                title: '使用 {{provider}} 登入 {{applicationName}}'
            },
            subtitle: '以繼續前往 {{applicationName}}',
            title: '登入',
            titleCombined: '繼續前往 {{applicationName}}'
        },
        totpMfa: {
            formTitle: '驗證碼',
            subtitle: '請輸入您在設定兩步驟驗證時收到的驗證碼以繼續',
            title: '兩步驟驗證'
        },
        web3Solana: {
            subtitle: '請選擇下方錢包以登入',
            title: '使用 Solana 登入'
        }
    },
    signInEnterPasswordTitle: '輸入您的密碼',
    signUp: {
        alternativePhoneCodeProvider: {
            resendButton: '沒收到代碼？重新傳送',
            subtitle: '請輸入已寄至您 {{provider}} 的驗證碼以繼續',
            title: '檢查您的 {{provider}}'
        },
        continue: {
            actionLink: '登入',
            actionText: '已經有帳戶了嗎？',
            subtitle: '以繼續前往 {{applicationName}}',
            title: '填寫缺少的欄位'
        },
        emailCode: {
            formSubtitle: '請輸入傳送至您電子郵件地址的驗證碼',
            formTitle: '驗證碼',
            resendButton: '重新傳送驗證碼',
            subtitle: '以繼續前往 {{applicationName}}',
            title: '驗證您的電子郵件'
        },
        emailLink: {
            clientMismatch: {
                subtitle: '請回到原本登入時使用的裝置與瀏覽器，點開驗證連結以繼續登入',
                title: '驗證連結無效於此裝置'
            },
            formSubtitle: '使用傳送至您電子郵件地址的驗證連結',
            formTitle: '驗證連結',
            loading: {
                title: '正在註冊…'
            },
            resendButton: '重新傳送連結',
            subtitle: '以繼續前往 {{applicationName}}',
            title: '驗證您的電子郵件',
            verified: {
                title: '註冊成功'
            },
            verifiedSwitchTab: {
                subtitle: '返回新開啟的分頁以繼續',
                subtitleNewTab: '返回上一個分頁以繼續',
                title: '電子郵件驗證成功'
            }
        },
        enterpriseConnections: {
            subtitle: '請選擇您想要繼續使用的企業帳戶。',
            title: '選擇一個企業帳戶'
        },
        legalConsent: {
            checkbox: {
                label__onlyPrivacyPolicy: '我同意 {{ privacyPolicyLink || link("隱私權政策") }}',
                label__onlyTermsOfService: '我同意 {{ termsOfServiceLink || link("服務條款") }}',
                label__termsOfServiceAndPrivacyPolicy: '我同意 {{ termsOfServiceLink || link("服務條款") }} 與 {{ privacyPolicyLink || link("隱私權政策") }}'
            },
            continue: {
                subtitle: '請閱讀並接受條款以繼續',
                title: '同意條款'
            }
        },
        phoneCode: {
            formSubtitle: '輸入傳送到您的電話號碼的驗證碼',
            formTitle: '驗證碼',
            resendButton: '重新傳送驗證碼',
            subtitle: '以繼續前往 {{applicationName}}',
            title: '驗證您的電話號碼'
        },
        restrictedAccess: {
            actionLink: '登入',
            actionText: '已經有帳戶了嗎？',
            blockButton__emailSupport: '電子郵件支援',
            blockButton__joinWaitlist: '加入等候名單',
            subtitle: '登入目前受到限制。如果您認為您應該有存取權，請聯繫支援。',
            subtitleWaitlist: '登入目前受到限制。想要早期存取？加入等候名單。',
            title: '存取受到限制'
        },
        start: {
            actionLink: '登入',
            actionLink__use_email: '使用電子郵件',
            actionLink__use_phone: '使用電話號碼',
            actionText: '已經有帳戶了嗎？',
            alternativePhoneCodeProvider: {
                actionLink: '使用其他方式',
                label: '{{provider}} 電話號碼',
                subtitle: '請輸入您的電話號碼以取得 {{provider}} 的驗證碼。',
                title: '使用 {{provider}} 登入 {{applicationName}}'
            },
            subtitle: '以繼續前往 {{applicationName}}',
            subtitleCombined: '以繼續前往 {{applicationName}}',
            title: '建立您的帳戶',
            titleCombined: '建立您的帳戶'
        },
        web3Solana: {
            subtitle: '請選擇下方錢包以註冊',
            title: '使用 Solana 註冊'
        }
    },
    socialButtonsBlockButton: '以 {{provider|titleize}} 帳戶登入',
    unstable__errors: {
        already_a_member_in_organization: '{{email}} 已經是組織的成員。',
        avatar_file_size_exceeded: '檔案大小超過10MB的上限。請選擇較小的檔案。',
        avatar_file_type_invalid: '不支援的檔案類型。請上傳 JPG、PNG、GIF 或 WEBP 格式的圖片。',
        captcha_invalid: '由於安全驗證失敗，註冊未成功。請重新整理頁面再試一次，或聯絡支援以取得協助。',
        captcha_unavailable: '由於機器人驗證失敗導致註冊未成功。請重新整理頁面再試一次，或聯絡支援以取得協助。',
        form_identifier_not_found: '我們無法找到具有這些資訊的帳戶。',
        form_new_password_matches_current: '新密碼不能與目前的密碼相同。',
        form_param_format_invalid__email_address: '電子郵件地址必須是有效的格式。',
        form_param_format_invalid__phone_number: '電話號碼必須是有效的國際格式。',
        form_param_max_length_exceeded__first_name: '名字不應超過 256 個字元。',
        form_param_max_length_exceeded__last_name: '姓氏不應超過 256 個字元。',
        form_param_max_length_exceeded__name: '名稱不應超過 256 個字元。',
        form_password_length_too_short: '您的密碼太短。長度必須至少為 8 個字元。',
        form_password_not_strong_enough: '您的密碼強度不足。',
        form_password_or_identifier_incorrect: '密碼或電子郵件地址不正確。請重試或使用其他方法。',
        form_password_pwned: '此密碼已在已知的資料外洩事件中出現，請改用其他密碼。',
        form_password_pwned__sign_in: '此密碼曾出現在資料外洩事件中，無法使用，請重設密碼。',
        form_password_size_in_bytes_exceeded: '您的密碼超過允許的大小上限，請縮短或移除部分特殊字元。',
        form_password_untrusted__sign_in: '您的密碼可能已外洩。為保護您的帳戶，請改用其他登入方式。登入後您將需要重設密碼。',
        form_password_validation_failed: '密碼驗證失敗',
        form_username_invalid_length: '您的使用者名稱長度必須介於 {{min_length}} 與 {{max_length}} 個字元之間。',
        form_username_needs_non_number_char: '您的使用者名稱必須包含至少一個非數字字元。',
        identification_deletion_failed: '您無法刪除最後一個驗證方式。',
        organization_not_found_or_unauthorized: '您已不再是組織的成員。請選擇或建立另一個組織。',
        organization_not_found_or_unauthorized_with_create_organization_disabled: '您已不再是組織的成員。請選擇另一個組織。',
        passkey_already_exists: '此裝置已註冊金鑰。',
        passkey_not_supported: '此裝置不支援金鑰。',
        passkey_pa_not_supported: '註冊需要平台驗證器，但此裝置不支援。',
        passkey_registration_cancelled: '金鑰註冊已取消或逾時。',
        passkey_retrieval_cancelled: '金鑰驗證已取消或逾時。',
        passwordComplexity: {
            maximumLength: '少於 {{length}} 個字元',
            minimumLength: '{{length}} 個或更多字元',
            requireLowercase: '一個小寫字母',
            requireNumbers: '一個數字',
            requireSpecialCharacter: '一個特殊字元',
            requireUppercase: '一個大寫字母',
            sentencePrefix: '您的密碼必須包含：'
        },
        password_confirmation_attempt_remaining: '密碼錯誤。您還有 1 次嘗試機會。',
        password_confirmation_attempts_remaining: '密碼錯誤。您還有 {{remainingAttempts}} 次嘗試機會。',
        password_confirmation_session_ended: '由於密碼確認嘗試次數已達上限，您的工作階段已結束。您的帳戶已被鎖定。請聯絡支援以解除鎖定。',
        phone_number_exists: '此電話號碼已被使用，請嘗試其他號碼。',
        session_exists: '您已經登錄。',
        web3_missing_identifier: '找不到 Web3 錢包擴充功能。請安裝以繼續。',
        web3_signature_request_rejected: '您已拒絕簽名請求。請再試一次以繼續。',
        web3_solana_signature_generation_failed: '產生簽名時發生錯誤。請再試一次以繼續。',
        zxcvbn: {
            couldBeStronger: '您的密碼強度尚可，但可以更安全。請嘗試增加長度或複雜度。',
            goodPassword: '密碼強度良好。',
            notEnough: '您的密碼強度不足。',
            suggestions: {
                allUppercase: '部分字母大寫，但非全部。',
                anotherWord: '增加更多、更少見的單字。',
                associatedYears: '避免使用與您相關的年份。',
                capitalization: '不僅首字母大寫。',
                dates: '避免使用與您相關的日期和年份。',
                l33t: '避免可預測的字母替換（例如用 "@" 取代 "a"）。',
                longerKeyboardPattern: '使用更長的鍵盤排列，並多次改變方向。',
                noNeed: '您無需使用符號、數字或大寫字母也能建立高強度密碼。',
                pwned: '若您在其他地方使用過此密碼，建議立即更換。',
                recentYears: '避免使用近年的年份。',
                repeated: '避免重複的單字和字元。',
                reverseWords: '避免常用詞語的反向拼寫。',
                sequences: '避免常見的字元序列。',
                useWords: '使用多個單字，但避免常用片語。'
            },
            warnings: {
                common: '這是一個常用的密碼。',
                commonNames: '常見的姓名容易被猜到。',
                dates: '日期易被猜到。',
                extendedRepeat: '重複的字元模式（例如 "abcabcabc"）容易被猜到。',
                keyPattern: '簡短的鍵盤排列容易被猜到。',
                namesByThemselves: '單獨使用姓名容易被猜到。',
                pwned: '您的密碼已在公開的資料外洩事件中出現。',
                recentYears: '近年的年份容易被猜到。',
                sequences: '常見的字元序列（例如 "abc"）容易被猜到。',
                similarToCommon: '此密碼與常見密碼相似。',
                simpleRepeat: '重複的字元（例如 "aaa"）容易被猜到。',
                straightRow: '鍵盤上成直線的按鍵容易被猜到。',
                topHundred: '這是非常常用的密碼。',
                topTen: '這是極常用的密碼。',
                userInputs: '密碼不應包含個人或頁面相關資訊。',
                wordByItself: '單獨使用單字容易被猜到。'
            }
        }
    }
};
