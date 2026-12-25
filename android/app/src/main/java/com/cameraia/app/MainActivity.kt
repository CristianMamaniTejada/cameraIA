package com.cameraia.app

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import com.cameraia.app.ui.AppController
import com.cameraia.app.ui.AppScreen
import com.cameraia.app.ui.CameraIaTheme

class MainActivity : ComponentActivity() {
    private lateinit var controller: AppController

    private val askCamera = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        controller.onPermissionsChanged()
    }
    private val askLocation = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        controller.setLocation(true)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
        )
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        controller = AppController(this)
        setContent {
            CameraIaTheme {
                AppScreen(
                    controller = controller,
                    onAskCamera = ::requestCamera,
                    onLocation = { on -> if (on) requestLocation() else controller.setLocation(false) },
                )
            }
        }
        if (savedInstanceState == null && !getPreferences(MODE_PRIVATE).getBoolean(ASKED, false)) requestCamera()
    }

    override fun onStart() {
        super.onStart()
        controller.onVisible()
    }

    override fun onResume() {
        super.onResume()
        controller.onResumed()
    }

    override fun onStop() {
        controller.onHidden()
        super.onStop()
    }

    override fun onDestroy() {
        controller.close()
        super.onDestroy()
    }

    /**
     * Pide cámara y micrófono. Si el usuario ya negó el permiso de forma permanente, Android no vuelve a preguntar:
     * se abren los ajustes de la app. Al arrancar solo se pide la primera vez; después, desde el botón.
     */
    private fun requestCamera() {
        val missing = when {
            !controller.ui.value.cameraGranted -> Manifest.permission.CAMERA
            controller.micMissing -> Manifest.permission.RECORD_AUDIO
            else -> return
        }
        val preferences = getPreferences(MODE_PRIVATE)
        if (preferences.getBoolean(ASKED, false) && !shouldShowRequestPermissionRationale(missing)) {
            startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
        } else {
            preferences.edit().putBoolean(ASKED, true).apply()
            askCamera.launch(arrayOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO))
        }
    }

    private fun requestLocation() {
        askLocation.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
    }

    private companion object {
        const val ASKED = "camera_asked"
    }
}
