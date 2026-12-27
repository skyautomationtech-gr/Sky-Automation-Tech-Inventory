import { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.skyautomationtech.inventory',
  appName: 'Stock Mate',
  webDir: 'dist',
  backgroundColor: '#0f172b',
  server: {
    androidScheme: 'https'
  }
};

export default config;
