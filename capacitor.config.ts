import { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.skyautomationtech.inventory',
  appName: 'Stock Mate',
  webDir: 'dist',
  server: {
    androidScheme: 'https'
  }
};

export default config;
