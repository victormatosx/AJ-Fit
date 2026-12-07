import React from 'react';
import { useTranslation } from 'react-i18next';
import { InAppNotificationBanner, type InAppNotificationBannerProps } from '../ui/InAppNotificationBanner';

/** One presentation for real delivery and the Dieta development preview. */
export function NutritionReadyNotification(props: Pick<InAppNotificationBannerProps, 'visible' | 'presentationKey' | 'onLayout' | 'onPresented' | 'onPress' | 'onDismiss'>) {
  const { t } = useTranslation('nutrition');
  return (
    <InAppNotificationBanner
      {...props}
      variant="messenger"
      title={t('onboarding.readyTitle')}
      body={t('onboarding.readyBody')}
      actionLabel={t('history.view')}
      dismissLabel={t('onboarding.dismiss')}
    />
  );
}
